#!/usr/bin/env python3
"""Local, authenticated Unix-socket adapter for NetworkManager on the Pi."""
import configparser
import hmac
import json
import os
from pathlib import Path
import re
import socketserver
import subprocess
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler


class AgentError(Exception):
    pass


def validate_credentials(value):
    if not isinstance(value, dict) or set(value) != {"ssid", "password"}:
        raise AgentError("SSID und WLAN-Passwort angeben.")
    ssid, password = value["ssid"], value["password"]
    if not isinstance(ssid, str) or not 1 <= len(ssid.encode("utf-8")) <= 32:
        raise AgentError("Der WLAN-Name muss 1–32 UTF-8-Bytes lang sein.")
    if any(ord(character) < 32 or ord(character) == 127 for character in ssid):
        raise AgentError("Der WLAN-Name enthält ungültige Steuerzeichen.")
    if not isinstance(password, str) or not 8 <= len(password) <= 63:
        raise AgentError("Das WLAN-Passwort muss 8–63 Zeichen lang sein.")
    if any(ord(character) < 32 or ord(character) > 126 for character in password):
        raise AgentError("Das Hotspot-Passwort benötigt druckbare ASCII-Zeichen.")
    return ssid, password


def keyfile_value(value):
    # GLib key files interpret backslash escapes and trim leading spaces.
    return value.replace("\\", "\\\\").replace(" ", "\\s")


def unescape(value):
    return re.sub(r"\\(\\|s)", lambda match: " " if match[1] == "s" else "\\", value)


class HotspotManager:
    address = "192.168.50.1"
    connection_name = "Growboss-Hotspot"

    def __init__(self, interface="wlan0", profile=None, runner=None):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,15}", interface):
            raise AgentError("Ungültige WLAN-Schnittstelle.")
        self.interface = interface
        self.profile = Path(profile or "/etc/NetworkManager/system-connections/growboss-hotspot.nmconnection")
        self.runner = runner or subprocess.run
        self.lock = threading.Lock()

    def nmcli(self, *arguments):
        try:
            result = self.runner(["/usr/bin/nmcli", "--wait", "20", *arguments],
                                 capture_output=True, text=True, timeout=25,
                                 env={**os.environ, "LC_ALL": "C"}, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise AgentError("NetworkManager ist nicht erreichbar.") from error
        if result.returncode:
            # Never return nmcli output or secret-bearing configuration to a client.
            raise AgentError("NetworkManager konnte die WLAN-Konfiguration nicht übernehmen.")
        return result.stdout.strip()

    def read_profile(self):
        parser = configparser.ConfigParser(interpolation=None)
        parser.read(self.profile, encoding="utf-8")
        if not parser.has_section("wifi") or not parser.has_section("wifi-security"):
            raise AgentError("Es wurde noch kein Growboss-Hotspot eingerichtet.")
        return {"ssid": unescape(parser["wifi"]["ssid"]),
                "password": unescape(parser["wifi-security"]["psk"]),
                "address": self.address}

    def status(self):
        empty = {"available": False, "active": False, "ssid": None,
                 "address": None, "message": None}
        try:
            supports_ap = self.nmcli("-g", "WIFI-PROPERTIES.AP", "device", "show", self.interface)
            if supports_ap != "yes":
                return {**empty, "message": "Diese WLAN-Schnittstelle unterstützt keinen Hotspot."}
            current = self.nmcli("--escape", "no", "-g", "GENERAL.CONNECTION", "device", "show", self.interface)
            active = current == self.connection_name
            if current not in ("", "--", self.connection_name):
                devices = self.nmcli("-t", "-f", "DEVICE,TYPE,STATE", "device", "status")
                alternate = any(len(parts := line.split(":")) >= 3 and
                                parts[0] != self.interface and parts[1] in ("ethernet", "wifi") and
                                parts[2].startswith("connected") for line in devices.splitlines())
                if not alternate:
                    return {**empty, "message": "Den Pi zuerst per LAN oder zweitem WLAN-Adapter verbinden; diese Schnittstelle wird für den Hotspot benötigt."}
            try:
                configured = self.read_profile()
            except (AgentError, OSError, configparser.Error, KeyError):
                configured = None
            return {"available": True, "active": active,
                    "ssid": configured["ssid"] if configured else None,
                    "address": self.address if active else None, "message": None}
        except AgentError as error:
            return {**empty, "message": str(error)}

    def configure(self, value):
        ssid, password = validate_credentials(value)
        with self.lock:
            status = self.status()
            if not status["available"]:
                raise AgentError(status["message"] or "Der Hotspot ist nicht verfügbar.")
            previous = self.profile.read_bytes() if self.profile.exists() else None
            previous_connection = self.nmcli("--escape", "no", "-g", "GENERAL.CONNECTION", "device", "show", self.interface)
            identifier = str(uuid.uuid5(uuid.NAMESPACE_DNS, "growboss-hotspot-" + self.interface))
            contents = f"""[connection]
id={self.connection_name}
uuid={identifier}
type=wifi
interface-name={self.interface}
autoconnect=true
autoconnect-priority=100

[wifi]
mode=ap
band=bg
ssid={keyfile_value(ssid)}
security=802-11-wireless-security

[wifi-security]
key-mgmt=wpa-psk
proto=rsn;
psk={keyfile_value(password)}

[ipv4]
method=shared
address1={self.address}/24

[ipv6]
method=disabled
"""
            self.write_profile(contents.encode("utf-8"))
            try:
                self.nmcli("connection", "load", str(self.profile))
                self.nmcli("connection", "up", "uuid", identifier, "ifname", self.interface)
                if not self.status()["active"]:
                    raise AgentError("Der Hotspot wurde nicht aktiv. Vorherige Verbindung bleibt erhalten.")
            except AgentError:
                if previous is not None:
                    self.write_profile(previous)
                    try:
                        self.nmcli("connection", "load", str(self.profile))
                    except AgentError:
                        pass
                else:
                    self.profile.unlink(missing_ok=True)
                    try:
                        self.nmcli("connection", "delete", "uuid", identifier)
                    except AgentError:
                        pass
                if previous_connection not in ("", "--"):
                    try:
                        self.nmcli("connection", "up", "id", previous_connection, "ifname", self.interface)
                    except AgentError:
                        pass
                raise
            return {"ssid": ssid, "password": password, "address": self.address}

    def write_profile(self, contents):
        self.profile.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(prefix=".growboss-", dir=self.profile.parent)
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(contents)
            os.replace(temporary, self.profile)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def credentials(self):
        with self.lock:
            if not self.status()["active"]:
                raise AgentError("Den Growboss-Hotspot zuerst aktivieren.")
            try:
                value = self.read_profile()
                validate_credentials({"ssid": value["ssid"], "password": value["password"]})
                return value
            except (OSError, KeyError, configparser.Error) as error:
                raise AgentError("Die Hotspot-Konfiguration ist nicht lesbar.") from error


class UnixHTTPServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def create_handler(manager, token):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_arguments):
            pass

        def reply(self, status, body):
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def authorized(self):
            supplied = self.headers.get("Authorization", "")
            if not hmac.compare_digest(supplied.encode("utf-8"), ("Bearer " + token).encode("utf-8")):
                self.reply(401, {"error": {"message": "Host-Dienst-Zugang erforderlich."}})
                return False
            return True

        def do_GET(self):
            if not self.authorized():
                return
            try:
                if self.path == "/status":
                    self.reply(200, manager.status())
                elif self.path == "/hotspot/credentials":
                    self.reply(200, manager.credentials())
                else:
                    self.reply(404, {"error": {"message": "Unbekannte Funktion."}})
            except AgentError as error:
                self.reply(409, {"error": {"message": str(error)}})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/hotspot":
                self.reply(404, {"error": {"message": "Unbekannte Funktion."}})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 2048:
                    raise AgentError("Ungültige Konfiguration.")
                value = json.loads(self.rfile.read(length))
                self.reply(200, manager.configure(value))
            except (ValueError, UnicodeError, AgentError) as error:
                message = str(error) if isinstance(error, AgentError) else "Ungültige Konfiguration."
                self.reply(400, {"error": {"message": message}})
            except OSError:
                self.reply(503, {"error": {"message": "Der Host-Dienst konnte die Konfiguration nicht speichern."}})
    return Handler


def main():
    if os.geteuid() != 0:
        raise SystemExit("Der Host-Dienst benötigt root für NetworkManager.")
    directory = Path(os.environ.get("GROWBOSS_HOST_DIRECTORY", "/run/growboss-host"))
    token = (directory / "token").read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise SystemExit("Ungültiger Host-Dienst-Token.")
    manager = HotspotManager(os.environ.get("GROWBOSS_WIFI_INTERFACE", "wlan0"))
    socket_path = directory / "agent.sock"
    socket_path.unlink(missing_ok=True)
    server = UnixHTTPServer(str(socket_path), create_handler(manager, token))
    os.chown(socket_path, 0, int(os.environ.get("GROWBOSS_API_GID", "1000")))
    os.chmod(socket_path, 0o660)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        socket_path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()

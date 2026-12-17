"""Private, single-worker ESP-IDF compiler. Never persist request secrets or build logs."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import math
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

PIN_POLICY = {
    "esp32": {"sensor": {32, 33, 34, 35, 36, 39}, "output": {4, 13, 14, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33}},
    "esp32c3": {"sensor": {0, 1, 3, 4}, "output": {4, 5, 6, 7, 10}},
    "esp32s3": {"sensor": {1, 2, 4, 5, 6, 7, 8, 9, 10}, "output": set(range(4, 19)) | {21, 38, 39, 40, 41, 42}},
}
MAX_REQUEST_BYTES = 16_384
BUILD_FAILED = "Die Firmware konnte nicht kompiliert werden."
BUILD_INTERRUPTED = "Der Build wurde durch einen Neustart unterbrochen."


class ValidationError(ValueError):
    pass


class BuildPendingError(RuntimeError):
    pass


def require(condition: bool) -> None:
    if not condition:
        raise ValidationError("Ungültige Build-Konfiguration.")


def object_fields(value, fields: set[str]) -> dict:
    require(isinstance(value, dict) and set(value) == fields)
    return value


def text(value, minimum: int, maximum: int) -> str:
    require(isinstance(value, str) and minimum <= len(value.encode("utf-8")) <= maximum and "\0" not in value)
    return value


def integer(value, minimum: int, maximum: int) -> int:
    require(type(value) is int and minimum <= value <= maximum)
    return value


def build_id(value: str) -> str:
    require(isinstance(value, str))
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError):
        raise ValidationError("Ungültige Build-ID.") from None
    require(str(parsed) == value)
    return value


def validate_wifi(value) -> None:
    wifi = object_fields(value, {"ssid", "password"})
    text(wifi["ssid"], 1, 32)
    password = text(wifi["password"], 0, 64)
    if password:
        passphrase_length = len(password.encode("utf-8"))
        hex_key = re.fullmatch(r"[0-9a-fA-F]{64}", password)
        require(8 <= passphrase_length <= 63 or hex_key is not None)


def validate_mqtt(value, node_key: str) -> None:
    mqtt = object_fields(value, {"host", "port", "username", "password"})
    host = text(mqtt["host"], 1, 253)
    require(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?", host) is not None)
    if re.fullmatch(r"[0-9.]+", host):
        try:
            ipaddress.IPv4Address(host)
        except ValueError:
            raise ValidationError("Ungültiger Brokerhost.") from None
    else:
        for label in host.split("."):
            require(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label) is not None)
    integer(mqtt["port"], 1, 65535)
    require(mqtt["username"] == node_key)
    text(mqtt["password"], 1, 256)


def validate_hardware(value, board: str) -> None:
    component_fields = {
        "soil": {"enabled", "pin", "dryRaw", "wetRaw"},
        "tank": {"enabled", "pin", "emptyRaw", "fullRaw"},
        "pump": {"enabled", "pin", "activeHigh", "flowMlPerSecond"},
        "light": {"enabled", "pin", "activeHigh"},
    }
    hardware = object_fields(value, set(component_fields))
    used_pins = set()
    for name, fields in component_fields.items():
        component = object_fields(hardware[name], fields)
        require(type(component["enabled"]) is bool)
        pin = integer(component["pin"], 0, 48)
        is_sensor = name in {"soil", "tank"}
        if is_sensor:
            first, second = ("dryRaw", "wetRaw") if name == "soil" else ("emptyRaw", "fullRaw")
            integer(component[first], 0, 4095)
            integer(component[second], 0, 4095)
            require(component[first] != component[second])
        else:
            require(type(component["activeHigh"]) is bool)
        if name == "pump":
            flow = component["flowMlPerSecond"]
            require(type(flow) in {int, float} and math.isfinite(flow) and 0 < flow <= 100)
        if component["enabled"]:
            allowed_pins = PIN_POLICY[board]["sensor" if is_sensor else "output"]
            require(pin in allowed_pins and pin not in used_pins)
            used_pins.add(pin)
    require(not hardware["pump"]["enabled"] or hardware["tank"]["enabled"])


def validate_request(value) -> dict:
    value = object_fields(value, {"id", "board", "nodeKey", "displayName", "wifi", "mqtt", "hardware"})
    build_id(value["id"])
    board = value["board"]
    require(board in PIN_POLICY)
    node_key = value["nodeKey"]
    require(isinstance(node_key, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", node_key) is not None)
    display_name = text(value["displayName"], 1, 480)
    # Match the API's 120 UTF-16 code units while accepting their UTF-8 encoding.
    require(len(display_name.encode("utf-16-le")) // 2 <= 120)
    validate_wifi(value["wifi"])
    validate_mqtt(value["mqtt"], node_key)
    validate_hardware(value["hardware"], board)
    return value


def c_string(value: str) -> str:
    """Fixed-width octal escapes also prevent injection and hex escape concatenation."""
    escaped = []
    for byte in value.encode("utf-8"):
        if 32 <= byte <= 126 and byte not in {34, 92}:
            escaped.append(chr(byte))
        else:
            escaped.append(f"\\{byte:03o}")
    return '"' + "".join(escaped) + '"'


def configuration_header(request: dict) -> str:
    values = {
        "GB_NODE_KEY": request["nodeKey"], "GB_DISPLAY_NAME": request["displayName"],
        "GB_WIFI_SSID": request["wifi"]["ssid"], "GB_WIFI_PASSWORD": request["wifi"]["password"],
        "GB_MQTT_HOST": request["mqtt"]["host"], "GB_MQTT_USERNAME": request["mqtt"]["username"],
        "GB_MQTT_PASSWORD": request["mqtt"]["password"], "GB_MQTT_PORT": request["mqtt"]["port"],
    }
    for component, fields in request["hardware"].items():
        for field, value in fields.items():
            field_name = re.sub(r"(?<!^)(?=[A-Z])", "_", field).upper()
            values[f"GB_{component.upper()}_{field_name}"] = value
    lines = ["#pragma once"]
    for key, value in values.items():
        if isinstance(value, str):
            value = c_string(value)
        elif type(value) is bool:
            value = int(value)
        lines.append(f"#define {key} {value}")
    return "\n".join(lines) + "\n"


def compiler_environment() -> dict[str, str]:
    jobs = os.environ.get("BUILDER_JOBS", "1")
    if not re.fullmatch(r"[1-8]", jobs):
        raise ValueError("BUILDER_JOBS muss zwischen 1 und 8 liegen.")
    wrapper = Path(__file__).resolve().parent / "bin" / "ninja"
    ninja = shutil.which("ninja")
    if not ninja or Path(ninja).resolve() == wrapper or not os.access(wrapper, os.X_OK):
        raise ValueError("Ninja oder die Begrenzung der Build-Parallelität fehlt.")
    # Keep secrets out of child processes and caches. CMake also builds the
    # bootloader as a separate subproject, which inherits this environment.
    env = os.environ.copy()
    env.pop("FIRMWARE_BUILDER_TOKEN", None)
    env.update(PATH=f"{wrapper.parent}{os.pathsep}{env.get('PATH', os.defpath)}",
               GROWBOSS_NINJA=str(Path(ninja).absolute()), BUILDER_JOBS=jobs,
               CMAKE_BUILD_PARALLEL_LEVEL=jobs, IDF_CCACHE_ENABLE="0", CCACHE_DISABLE="1")
    return env


def compile_command(command: list[str], directory: Path) -> None:
    process = subprocess.Popen(command, cwd=directory, env=compiler_environment(),
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        result = process.wait(timeout=1800)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        raise RuntimeError(BUILD_FAILED) from None
    if result != 0:
        raise RuntimeError(BUILD_FAILED)


def compile_firmware(request: dict, archive: Path, source: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="growboss-firmware-") as temporary:
        project = Path(temporary) / "firmware"
        shutil.copytree(source, project, ignore=shutil.ignore_patterns("build", "sdkconfig", "sdkconfig.old", "generated_config.h", "__pycache__"))
        header = project / "main" / "generated_config.h"
        header.write_text(configuration_header(request))
        header.chmod(0o600)
        # ESP-IDF 5.5.1 merge-bin already depends on the full build. Start at
        # main and follow its declared dependencies instead of compiling every SDK component.
        compile_command(["idf.py", "-G", "Ninja", "-D", f"IDF_TARGET={request['board']}",
                         "-D", "COMPONENTS=main", "merge-bin", "-o", "firmware.bin", "-f", "raw"], project)
        binary = project / "build" / "firmware.bin"
        require(binary.is_file() and binary.stat().st_size > 65536)
        manifest = {
            "id": request["id"], "board": request["board"], "nodeKey": request["nodeKey"],
            "displayName": request["displayName"], "firmwareVersion": "growboss-espidf-1.0.1",
            "espIdfVersion": "5.5.1", "file": "firmware.bin", "offset": 0,
            "hardware": request["hardware"],
        }
        instructions = f"""# Growboss-Firmware flashen

Zielchip: {request['board']}. Node: {request['nodeKey']}.
Die Datei firmware.bin enthält Bootloader, Partitionstabelle und Anwendung.
Sie wird vollständig ab Adresse 0x0 geschrieben. Mindestens 4 MB Flash erforderlich.

1. Pumpe und Lichtversorgung vor dem Flashen abtrennen. ESP32 per Daten-USB anschließen.
2. Python installieren, dann: python -m pip install esptool
3. Den seriellen Port bestimmen (Windows COM…, macOS /dev/cu.…, Linux /dev/ttyUSB…).
4. Flashen: python -m esptool --chip {request['board']} --port PORT write-flash 0x0 firmware.bin
   Falls keine Verbindung: BOOT halten, RESET kurz drücken, BOOT nach Verbindungsaufbau loslassen.
5. RESET drücken. Der Node verbindet sich mit dem gewählten WLAN und MQTT-Broker.

GPIO-Zuordnung und Polarität stehen in manifest.json. Nur die ausdrücklich aktivierten
Bauteile werden betrieben. Analogsignale dürfen höchstens 3,3 V liefern. Pumpe und
Licht niemals direkt am GPIO betreiben: geeignete MOSFET-/Treiberstufe und bei einer
DC-Pumpe Freilaufdiode verwenden; gemeinsame Masse. Ein externer Widerstand hält
den Pumpentreiber während Boot/Reset ausgeschaltet. ADC-Kalibrierung muss zu den
realen Sensoren passen. GPIO37/38 sind auf üblichen WROOM-Boards nicht herausgeführt;
C3 GPIO2/S3 GPIO3 beeinflussen als Strapping-Pins den Bootmodus.

Die Firmware enthält die benötigten WLAN- und Node-Zugangsdaten binär eingebettet.
ZIP vertraulich behandeln. Keine Credentials stehen in Manifest oder Anleitung.
Ein Reflash/erase-flash löscht lokale Bewässerungsreservierungen: erst nach Abklingen
des 24-Stunden-Budgets erneut bewässern. Der Builder flasht keine Hardware automatisch.
"""
        temporary_archive = archive.with_suffix(".tmp")
        try:
            with zipfile.ZipFile(temporary_archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as output:
                digest = hashlib.sha256()
                with binary.open("rb") as source_file, output.open("firmware.bin", "w") as firmware:
                    while chunk := source_file.read(65536):
                        digest.update(chunk)
                        firmware.write(chunk)
                manifest["sha256"] = digest.hexdigest()
                output.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
                output.writestr("FLASHEN.md", instructions)
            temporary_archive.chmod(0o600)
            os.replace(temporary_archive, archive)
        finally:
            temporary_archive.unlink(missing_ok=True)


class BuildStore:
    def __init__(self, directory: Path, source: Path, compiler=compile_firmware, start_worker=True):
        self.directory = directory
        self.source = source
        self.compiler = compiler
        directory.mkdir(parents=True, exist_ok=True)
        directory.chmod(0o700)
        self.lock = threading.Lock()
        # Keep active jobs in memory. Terminal states can be read by UUID
        # directly from the existing private status files, even after restart.
        self.jobs: dict[str, dict] = {}
        self.queue: queue.Queue = queue.Queue(maxsize=16)
        with os.scandir(directory) as entries:
            for entry in entries:
                if not entry.name.endswith(".json"):
                    continue
                try:
                    state = self.lookup(entry.name[:-5])
                    if not state:
                        continue
                    if state["status"] in {"QUEUED", "BUILDING"}:
                        state.update(status="FAILED", errorMessage=BUILD_INTERRUPTED)
                        self.persist(state)
                    if state["status"] == "READY" and not self.archive(state["id"]).is_file():
                        state.update(status="FAILED", errorMessage=BUILD_FAILED)
                        self.persist(state)
                except (OSError, ValueError):
                    continue
        if start_worker:
            threading.Thread(target=self.work, daemon=True, name="idf-compiler").start()

    def archive(self, identifier: str) -> Path:
        return self.directory / f"{build_id(identifier)}.zip"

    def lookup(self, identifier: str) -> dict | None:
        if identifier in self.jobs:
            return self.jobs[identifier]
        path = self.directory / f"{build_id(identifier)}.json"
        try:
            state = json.loads(path.read_text())
            require(state["id"] == identifier and state["status"] in {"QUEUED", "BUILDING", "READY", "FAILED"})
            require(state["errorMessage"] is None or isinstance(state["errorMessage"], str))
            return state
        except (FileNotFoundError, ValueError, KeyError, TypeError):
            return None

    def persist(self, state: dict) -> None:
        path = self.directory / f"{state['id']}.json"
        temporary = path.with_suffix(".tmp")
        with temporary.open("w") as output:
            os.chmod(temporary, 0o600)
            json.dump(state, output, ensure_ascii=False)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)

    @staticmethod
    def public(state: dict) -> dict:
        return {key: state[key] for key in ("id", "status", "errorMessage")}

    def submit(self, request: dict) -> dict:
        with self.lock:
            existing = self.lookup(request["id"])
            if existing:
                return self.public(existing)
            if self.queue.full():
                raise queue.Full
            state = {key: request[key] for key in ("id", "board", "nodeKey", "displayName")}
            state.update(status="QUEUED", errorMessage=None)
            self.persist(state)
            self.jobs[state["id"]] = state
            self.queue.put_nowait(request)
            return self.public(state)

    def get(self, identifier: str) -> dict | None:
        with self.lock:
            state = self.lookup(identifier)
            return self.public(state) if state else None

    def delete(self, identifier: str) -> None:
        identifier = build_id(identifier)
        with self.lock:
            state = self.lookup(identifier)
            if state and state["status"] in {"QUEUED", "BUILDING"}:
                raise BuildPendingError
            # Keep the in-memory state until all removals succeed so an I/O failure
            # can be retried. UUID-only paths also cover interrupted orphan files.
            for suffix in (".zip", ".tmp", ".json"):
                (self.directory / f"{identifier}{suffix}").unlink(missing_ok=True)
            self.jobs.pop(identifier, None)

    def work(self) -> None:
        while True:
            request = self.queue.get()
            identifier = request["id"]
            try:
                with self.lock:
                    self.jobs[identifier].update(status="BUILDING")
                    self.persist(self.jobs[identifier])
                self.compiler(request, self.archive(identifier), self.source)
                status, error = "READY", None
            except Exception:
                try:
                    self.archive(identifier).unlink(missing_ok=True)
                except OSError:
                    pass
                status, error = "FAILED", BUILD_FAILED
            finally:
                request.clear()  # Best-effort release of in-memory credential references.
            with self.lock:
                self.jobs[identifier].update(status=status, errorMessage=error)
                try:
                    self.persist(self.jobs[identifier])
                except OSError:
                    self.jobs[identifier].update(status="FAILED", errorMessage=BUILD_FAILED)
                else:
                    self.jobs.pop(identifier)
            self.queue.task_done()


def make_handler(store: BuildStore, token: str):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args):
            pass  # Paths, request bodies and tokens never enter service logs.

        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def send_json(self, status: int, value: dict):
            data = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(data)
            self.close_connection = True

        def authorized(self) -> bool:
            value = self.headers.get("Authorization", "")
            if not hmac.compare_digest(value.encode(), ("Bearer " + token).encode()):
                self.send_json(401, {"errorMessage": "Nicht autorisiert."})
                return False
            return True

        def do_DELETE(self):
            if not self.authorized():
                return
            match = re.fullmatch(r"/builds/([^/]+)", urlsplit(self.path).path)
            if not match:
                self.send_json(404, {"errorMessage": "Endpunkt nicht gefunden."})
                return
            try:
                store.delete(match[1])
            except ValidationError:
                self.send_json(400, {"errorMessage": "Ungültige Build-ID."})
            except BuildPendingError:
                self.send_json(409, {"errorMessage": "Ein wartender oder laufender Build kann nicht gelöscht werden."})
            except OSError:
                self.send_json(503, {"errorMessage": "Der Builddienst ist nicht verfügbar."})
            else:
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/health":
                self.send_json(200, {"status": "ok"})
                return
            if not self.authorized():
                return
            match = re.fullmatch(r"/builds/([0-9a-f-]{36})(/download)?", path)
            if not match:
                self.send_json(404, {"errorMessage": "Build nicht gefunden."})
                return
            try:
                identifier = build_id(match[1])
                state = store.get(identifier)
                if state is None:
                    self.send_json(404, {"errorMessage": "Build nicht gefunden."})
                elif not match[2]:
                    self.send_json(200, state)
                elif state["status"] != "READY":
                    self.send_json(409, {"errorMessage": "Build ist noch nicht verfügbar."})
                else:
                    with store.archive(identifier).open("rb") as archive:
                        self.send_response(200)
                        self.send_header("Content-Type", "application/zip")
                        self.send_header("Content-Disposition", f'attachment; filename="growboss-{identifier}.zip"')
                        self.send_header("Content-Length", str(os.fstat(archive.fileno()).st_size))
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        shutil.copyfileobj(archive, self.wfile)
            except (ValidationError, OSError):
                self.send_json(404, {"errorMessage": "Build nicht gefunden."})

        def do_POST(self):
            if not self.authorized():
                return
            if urlsplit(self.path).path != "/builds":
                self.send_json(404, {"errorMessage": "Endpunkt nicht gefunden."})
                return
            try:
                require(self.headers.get("Transfer-Encoding") is None)
                require(self.headers.get("Content-Type", "").split(";")[0] == "application/json")
                length = int(self.headers.get("Content-Length", "0"))
                require(0 < length <= MAX_REQUEST_BYTES)
                def unique_object(pairs):
                    result = {}
                    for key, value in pairs:
                        require(key not in result)
                        result[key] = value
                    return result
                request = validate_request(json.loads(self.rfile.read(length), object_pairs_hook=unique_object))
                self.send_json(202, store.submit(request))
            except queue.Full:
                self.send_json(503, {"errorMessage": "Die Build-Warteschlange ist voll."})
            except (ValueError, TypeError, KeyError, UnicodeError, RecursionError):
                self.send_json(400, {"errorMessage": "Ungültige Build-Konfiguration."})
            except OSError:
                self.send_json(503, {"errorMessage": "Der Builddienst ist nicht verfügbar."})

    return Handler


if __name__ == "__main__":
    os.umask(0o077)
    bearer = os.environ.get("FIRMWARE_BUILDER_TOKEN", "")
    if len(bearer) < 32:
        raise SystemExit("FIRMWARE_BUILDER_TOKEN muss mindestens 32 Zeichen enthalten.")
    try:
        compiler_environment()
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    store = BuildStore(Path(os.environ.get("BUILDER_DATA", "/data")), Path(os.environ.get("FIRMWARE_SOURCE", "/opt/growboss/firmware")))
    server = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("BUILDER_PORT", "3012"))), make_handler(store, bearer))
    server.daemon_threads = True
    server.serve_forever()

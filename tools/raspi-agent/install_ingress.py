#!/usr/bin/env python3
"""Install the Pi's interface-bound listeners for the three published services."""
import argparse
import ipaddress
import os
from pathlib import Path
import re
import subprocess
import tempfile

from agent import HotspotManager


BACKENDS = {"web": 13000, "grafana": 13002, "mqtt": 11883}
DEFAULT_PORTS = {"web": 3000, "grafana": 3002, "mqtt": 1883}


def published_ports(lines):
    # Compose's interpolation environment can contain credentials. Read only the
    # three relevant settings, and never echo the input.
    ports = DEFAULT_PORTS.copy()
    keys = {f"{name.upper()}_PORT": name for name in ports}
    for line in lines:
        key, separator, value = line.rstrip("\r\n").partition("=")
        if separator and key in keys and value:
            if not re.fullmatch(r"[0-9]{1,5}", value):
                raise ValueError(f"{key} muss eine gültige TCP-Portnummer sein.")
            ports[keys[key]] = int(value)
    return ports


def build_units(ethernet, wifi, ports, proxy):
    for interface in (ethernet, wifi):
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,15}", interface) or interface == "lo":
            raise ValueError(f"Ungültige Netzwerkschnittstelle: {interface!r}")
    if ethernet == wifi:
        raise ValueError("Ethernet und WLAN benötigen getrennte Schnittstellen.")
    if any(not 1 <= port <= 65535 for port in ports.values()):
        raise ValueError("TCP-Ports müssen zwischen 1 und 65535 liegen.")
    if ports["web"] == ports["grafana"] or {ports["web"], ports["grafana"]} & set(BACKENDS.values()):
        raise ValueError("Die Ethernet-Ports müssen verschieden sein und dürfen keinen internen Weiterleitungsport belegen.")

    units = {}
    for name, backend in BACKENDS.items():
        hotspot = name == "mqtt"
        interface = wifi if hotspot else ethernet
        address = HotspotManager.address if hotspot else "0.0.0.0"
        # A literal dash in a systemd device-unit path is escaped as \x2d.
        device = interface.replace("-", r"\x2d")
        base = f"growboss-{name}-ingress"
        socket = f"""[Socket]
ListenStream={address}:{ports[name]}
BindToDevice={interface}
FreeBind={'yes' if hotspot else 'no'}

[Install]
WantedBy=sys-subsystem-net-devices-{device}.device
"""
        service = f"""[Unit]
BindsTo={base}.socket
After={base}.socket

[Service]
ExecStart={proxy} 127.0.0.1:{backend}
DynamicUser=yes
NoNewPrivileges=yes
"""
        units[base] = (interface, socket, service)
    return units


def install_units(units, directory=Path("/etc/systemd/system"), devices=Path("/sys/class/net")):
    def systemctl(*arguments):
        subprocess.run(["systemctl", *arguments], check=True)

    for base, (_, socket, service) in units.items():
        socket_path = directory / f"{base}.socket"
        service_path = directory / f"{base}.service"
        # Install the service first so even an interrupted first install leaves
        # no socket unit pointing to a missing executable service.
        files = [(service_path, service), (socket_path, socket)]
        changed = [(path, data) for path, data in files if not path.exists() or path.read_text() != data]
        if changed and socket_path.exists():
            # The running proxy holds a copy of the old listening socket.
            systemctl("stop", *(path.name for path, _ in files if path.exists()))
        for path, data in changed:
            with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as temp:
                temp.write(data)
            os.chmod(temp.name, 0o644)
            os.replace(temp.name, path)

    # reenable removes stale device dependencies if an interface was renamed. It
    # also reloads the manager. A device arriving later starts its own sockets.
    systemctl("reenable", *(f"{base}.socket" for base in units))
    for base, (interface, _, _) in units.items():
        if (devices / interface).exists():
            systemctl("start", f"{base}.socket")


def ethernet_address(interface):
    result = subprocess.run(["nmcli", "-g", "IP4.ADDRESS", "device", "show", interface],
                            capture_output=True, text=True, check=False)
    for line in result.stdout.splitlines():
        try:
            return str(ipaddress.IPv4Interface(line.strip()).ip)
        except ValueError:
            continue
    return "<Ethernet-IP-des-Pi>"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Konfiguration ohne Änderungen prüfen.")
    args = parser.parse_args()
    proxy = next((path for path in ("/usr/lib/systemd/systemd-socket-proxyd",
                                    "/lib/systemd/systemd-socket-proxyd") if os.access(path, os.X_OK)), None)
    if proxy is None:
        parser.exit(1, "systemd-socket-proxyd fehlt. Das systemd-Paket auf dem Pi prüfen.\n")
    ethernet = os.environ.get("GROWBOSS_ETHERNET_INTERFACE", "eth0")
    wifi = os.environ.get("GROWBOSS_WIFI_INTERFACE", "wlan0")
    try:
        # Use the same .env and shell overrides as the containers. An unsuccessful
        # Compose command must abort the install before any listeners are changed.
        config = subprocess.check_output(["docker", "compose", "config", "--environment"], text=True)
        ports = published_ports(config.splitlines())
        units = build_units(ethernet, wifi, ports, proxy)
    except ValueError as error:
        parser.error(str(error))
    if not args.check:
        install_units(units)
        address = ethernet_address(ethernet)
        print(f"Dashboard ({ethernet}): http://{address}:{ports['web']}")
        print(f"Grafana ({ethernet}): http://{address}:{ports['grafana']}")
        print(f"MQTT im Pi-Hotspot ({wifi}): {HotspotManager.address}:{ports['mqtt']}")


if __name__ == "__main__":
    main()

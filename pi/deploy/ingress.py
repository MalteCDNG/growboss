"""Reuse the project's interface-bound proxies, without Docker or Grafana."""
import argparse
import os
from pathlib import Path
import subprocess
import sys


def check_architecture(binary, system, cpu):
    """Reject the wrong release before replacing a working controller."""
    with binary.open('rb') as program:
        header = program.read(20)
    if header[:4] != b'\x7fELF' or header[5:6] != b'\x01':
        raise ValueError('Ungültige Programmdatei im Release.')
    machine = int.from_bytes(header[18:20], 'little')
    if system == 'arm64' and cpu == 'aarch64' and machine == 183:
        return
    if system == 'armhf' and cpu in ('armv7l', 'armv8l', 'aarch64') and machine == 40:
        return
    raise ValueError(f'Paket passt nicht zu {system} auf {cpu}. ARM64 oder ARMv7 ab Pi 2 wählen.')


def build(project, ethernet, wifi):
    sys.path.insert(0, str(project / 'tools' / 'raspi-agent'))
    import install_ingress as ingress

    proxy = next((p for p in ('/usr/lib/systemd/systemd-socket-proxyd',
                               '/lib/systemd/systemd-socket-proxyd') if os.access(p, os.X_OK)), None)
    if not proxy:
        raise ValueError('systemd-socket-proxyd fehlt.')
    units = ingress.build_units(ethernet, wifi, ingress.DEFAULT_PORTS, proxy)
    units.pop('growboss-grafana-ingress')
    result = {}
    for name, (interface, socket, service) in units.items():
        new_name = name.replace('growboss-', 'growboss-pi-')
        limit = 32 if name == 'growboss-web-ingress' else 127
        options = f'--connections-max={limit} --exit-idle-time=60s'
        service = service.replace(name, new_name).replace(proxy, f'{proxy} {options}')
        result[new_name] = interface, socket, service
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('project', type=Path)
    parser.add_argument('ethernet')
    parser.add_argument('wifi')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    try:
        if args.check:
            system = subprocess.check_output(['dpkg', '--print-architecture'], text=True).strip()
            check_architecture(args.project / 'growboss-pi', system, os.uname().machine)
        units = build(args.project, args.ethernet, args.wifi)
    except ValueError as exc:
        parser.error(str(exc))
    if not args.check:
        from install_ingress import install_units
        install_units(units)

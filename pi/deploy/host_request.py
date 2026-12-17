"""Process one systemd-accepted request with the original NetworkManager adapter."""
import fcntl
import os
from pathlib import Path
import re
import socket
import sys


def handle(connection, handler, manager, token_file):
    # A separate Python process handles each connection. Serialize access to
    # the network profile across processes, including rollback on failure.
    connection.settimeout(5)
    with token_file.open('r', encoding='ascii') as source:
        fcntl.flock(source, fcntl.LOCK_EX)
        token = source.read(66).strip()
        if not re.fullmatch('[a-f0-9]{64}', token):
            raise SystemExit('Ungültiger Host-Token.')
        handler(manager, token)(connection, None, None)


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from agent import create_handler, HotspotManager
    manager = HotspotManager(os.environ['GROWBOSS_WIFI_INTERFACE'])
    with socket.socket(fileno=0) as connection:
        handle(connection, create_handler, manager, Path('/etc/growboss-pi-host/token'))

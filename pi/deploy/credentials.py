"""One-shot ACL generator, run unprivileged with the broker stopped."""
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile


def private_token(entry):
    # Reject symlinks, pipes, devices, oversized files and public passwords.
    fd = os.open(entry, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as source:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
            raise ValueError("private regular files required")
        data = source.read(259)
    if not re.fullmatch(rb'[A-Za-z0-9_-]{16,256}(?:\r?\n)?', data):
        raise ValueError("invalid node password")
    return data.rstrip().decode('ascii')


def generate(nodes, out, username, password, hasher='/usr/bin/mosquitto_passwd'):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', username):
        raise ValueError("invalid broker user")
    if password.startswith("CHANGE_ME") or not re.fullmatch(r'[A-Za-z0-9_-]{16,256}', password):
        raise ValueError("invalid broker password")
    if nodes.is_symlink() or not nodes.is_dir():
        raise ValueError("missing private node directory")

    # The temporary directory and all work files live in tmpfs. Mosquitto
    # only starts after this unit succeeds, so a failed update is fail-closed.
    with tempfile.TemporaryDirectory(dir=out) as temp:
        acl = Path(temp, 'acl')
        passwords = Path(temp, 'passwords')
        with acl.open('x') as permissions, passwords.open('x') as plain:
            def account(user, secret, api=False):
                plain.write(f'{user}:{secret}\n')
                permissions.write(f'user {user}\n')
                key = '+' if api else user
                for kind in ('status', 'telemetry', 'events', 'commands', 'config'):
                    reading = (kind in ('status', 'telemetry', 'events')) == api
                    operation = 'read' if reading else 'write'
                    permissions.write(f'topic {operation} growboss/nodes/{key}/{kind}\n')

            account(username, password, api=True)
            for entry in nodes.iterdir():
                if entry.name.startswith('.'):
                    continue  # Rust atomically publishes/withdraws visible files.
                if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', entry.name) or entry.name == username:
                    raise ValueError("invalid node key")
                account(entry.name, private_token(entry))

        # Fixed PBKDF2 works on Mosquitto 2.0 and 2.1 without Argon2's RAM
        # overhead. The 256-bit random credentials never appear in argv.
        subprocess.run([hasher, '-H', 'sha512-pbkdf2', '-U', str(passwords)],
                       env={'LC_ALL': 'C'}, check=True, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=60)
        with passwords.open('rb') as source:
            for line in source:
                if not re.fullmatch(rb'[A-Za-z0-9_-]+:\$7\$[^\r\n]+\n?', line):
                    raise ValueError("hashing failed")
        for path in (passwords, acl):
            path.chmod(0o640)
            path.replace(out / path.name)


if __name__ == '__main__':
    try:
        generate(Path('/var/lib/growboss-pi/nodes'), Path('/run/growboss-pi-auth'),
                 os.environ['MQTT_USERNAME'], os.environ['MQTT_PASSWORD'])
    except (ValueError, KeyError, OSError, subprocess.SubprocessError):
        raise SystemExit('MQTT-Zugangsdaten ungültig oder nicht lesbar. Dateirechte und Mosquitto prüfen.')

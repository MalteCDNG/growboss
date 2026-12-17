#!/usr/bin/env python3
"""Create private Compose credentials once, independent of the working directory."""
import os
from pathlib import Path
import secrets


def initialize(directory):
    destination = directory / '.env'
    os.umask(0o077)
    temp = directory / ('.env.' + secrets.token_hex(8))
    with temp.open('x') as out:
        for variable in ('PI_MQTT_PASSWORD', 'PI_BUILDER_TOKEN'):
            print(variable + '=' + secrets.token_hex(32), file=out)
    try:
        # Publish only a complete file. Never follow or replace an existing link.
        os.link(temp, destination)
    except FileExistsError:
        if destination.is_symlink() or not destination.is_file() or destination.stat().st_mode & 0o077:
            raise SystemExit('docker/.env muss eine private Datei sein (chmod 600).')
        print('Vorhandene docker/.env bleibt unverändert.')
    else:
        print('Private Zugangsdaten in docker/.env angelegt.')
    finally:
        temp.unlink()


if __name__ == '__main__':
    initialize(Path(__file__).resolve().parent)

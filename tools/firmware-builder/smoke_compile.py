"""Run inside the builder image: compile real merged images using public test credentials."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile
import server
from test_builder import request

parser = argparse.ArgumentParser()
parser.add_argument("--boards", nargs="+", choices=list(server.PIN_POLICY), default=list(server.PIN_POLICY))
parser.add_argument("--output", default="/tmp/firmware-smoke")
args = parser.parse_args()
output = Path(args.output)
output.mkdir(parents=True, exist_ok=True)


def diagnostic_compile(command, directory):
    with tempfile.TemporaryFile(mode="w+") as log:
        process = subprocess.run(command, cwd=directory, env=server.compiler_environment(),
                                 stdout=log, stderr=subprocess.STDOUT, timeout=1800)
        if process.returncode:
            log.seek(0)
            print("\n".join(log.read().splitlines()[-100:]))
            raise RuntimeError("Public fixture compilation failed.")


server.compile_command = diagnostic_compile
for board in args.boards:
    artifact = output / f"{board}.zip"
    server.compile_firmware(server.validate_request(request(board)), artifact, Path("/opt/growboss/firmware"))
    with zipfile.ZipFile(artifact) as archive:
        assert set(archive.namelist()) == {"firmware.bin", "manifest.json", "FLASHEN.md"}
        manifest = json.loads(archive.read("manifest.json"))
        binary = archive.read("firmware.bin")
        assert manifest["offset"] == 0 and manifest["board"] == board
        assert manifest["sha256"] == hashlib.sha256(binary).hexdigest()
        assert len(binary) > 65536
    print(f"{board}: real ESP-IDF merged image OK ({len(binary)} bytes)", flush=True)

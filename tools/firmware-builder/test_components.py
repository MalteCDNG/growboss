"""Execute the actual platform-independent C components against the SDK's cJSON."""
from pathlib import Path
import os
import subprocess
import tempfile

source = Path(os.environ.get("FIRMWARE_SOURCE", "/opt/growboss/firmware"))
json_source = Path(os.environ.get("IDF_PATH", "/opt/esp/idf")) / "components" / "json" / "cJSON"
with tempfile.TemporaryDirectory() as temporary:
    for test in ("safety", "protocol"):
        command = ["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-I", str(source / "main")]
        sources = [source / "main" / "safety.c", source / "tests" / f"{test}_test.c"]
        if test == "protocol":
            command += ["-I", str(json_source)]
            sources += [source / "main" / "protocol.c", json_source / "cJSON.c"]
        binary = Path(temporary) / test
        subprocess.run(command + [str(path) for path in sources] + ["-lm", "-o", str(binary)], check=True)
        subprocess.run([str(binary)], check=True)

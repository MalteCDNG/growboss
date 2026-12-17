import copy
import contextlib
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
import uuid
import zipfile
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from server import (BuildPendingError, BuildStore, ValidationError, c_string, compile_firmware,
                    compiler_environment, configuration_header, make_handler, validate_request)


def request(board="esp32"):
    pins = {"esp32": (34, 35, 26, 27), "esp32c3": (0, 1, 4, 5), "esp32s3": (1, 2, 4, 5)}[board]
    return {
        "id": str(uuid.uuid4()), "board": board, "nodeKey": "GB-TEST", "displayName": "Test-Node",
        "wifi": {"ssid": "compile-test", "password": "compile-test-password"},
        "mqtt": {"host": "192.168.1.10", "port": 1883, "username": "GB-TEST", "password": "node-test-password"},
        "hardware": {
            "soil": {"enabled": True, "pin": pins[0], "dryRaw": 3000, "wetRaw": 1000},
            "tank": {"enabled": True, "pin": pins[1], "emptyRaw": 1000, "fullRaw": 3000},
            "pump": {"enabled": True, "pin": pins[2], "activeHigh": True, "flowMlPerSecond": 10},
            "light": {"enabled": True, "pin": pins[3], "activeHigh": True},
        },
    }


class ValidationTests(unittest.TestCase):
    def test_three_boards_and_optional_disconnected_hardware(self):
        for board in ("esp32", "esp32c3", "esp32s3"):
            value = request(board)
            self.assertEqual(validate_request(value), value)
        value = request()
        for component in value["hardware"].values():
            component.update(enabled=False, pin=0)
        self.assertEqual(validate_request(value), value)

    def test_pin_injection_flash_boot_adc_and_duplicates_are_rejected(self):
        for component, pin in (("soil", 27), ("soil", 37), ("pump", 6), ("pump", 34)):
            value = request()
            value["hardware"][component]["pin"] = pin
            with self.assertRaises(ValidationError):
                validate_request(value)
        for board, pin in (("esp32c3", 2), ("esp32s3", 3)):
            value = request(board)
            value["hardware"]["soil"]["pin"] = pin
            with self.assertRaises(ValidationError):
                validate_request(value)
        value = request()
        value["hardware"]["light"]["pin"] = 26
        with self.assertRaises(ValidationError):
            validate_request(value)

    def test_enabled_pump_requires_an_enabled_tank(self):
        value = request()
        value["hardware"]["tank"]["enabled"] = False
        with self.assertRaises(ValidationError):
            validate_request(value)
        value["hardware"]["pump"]["enabled"] = False
        self.assertEqual(validate_request(value), value)

    def test_limits_credentials_topic_keys_and_calibration(self):
        for path, invalid in [(("id",), "../../bad"), (("nodeKey",), "bad/#"), (("mqtt", "host"), "mqtt://host"),
                              (("mqtt", "username"), "growboss-backend"), (("mqtt", "port"), True),
                              (("wifi", "ssid"), "x" * 33), (("hardware", "pump", "flowMlPerSecond"), float("nan")),
                              (("hardware", "soil", "wetRaw"), 3000)]:
            value = request()
            target = value
            for field in path[:-1]:
                target = target[field]
            target[path[-1]] = invalid
            with self.assertRaises(ValidationError):
                validate_request(value)

    def test_c_escape_prevents_preprocessor_injection_and_preserves_utf8_bytes(self):
        escaped = c_string('"\\\n#define ATTACK 1\nä')
        self.assertNotIn("\n", escaped)
        self.assertTrue(escaped.startswith('"\\042\\134\\012'))
        self.assertIn("\\303\\244", escaped)
        value = request()
        value["wifi"]["password"] = 'pass"\\word'
        header = configuration_header(value)
        self.assertIn('#define GB_WIFI_PASSWORD "pass\\042\\134word"', header)
        self.assertIn("#define GB_PUMP_FLOW_ML_PER_SECOND 10", header)

    def test_display_name_matches_api_unicode_length_boundary(self):
        for name in ("ä" * 120, "🌱" * 60):
            value = request()
            value["displayName"] = name
            self.assertEqual(validate_request(value), value)
        for name in ("ä" * 121, "🌱" * 61):
            value = request()
            value["displayName"] = name
            with self.assertRaises(ValidationError):
                validate_request(value)


class CompilerTests(unittest.TestCase):
    def test_ninja_and_nested_bootloader_limits_and_no_secrets_in_environment(self):
        with tempfile.TemporaryDirectory() as directory:
            real = Path(directory) / "ninja"
            real.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
            real.chmod(0o700)
            for jobs in (None, "2", "8"):
                with patch.dict(os.environ, PATH=directory, FIRMWARE_BUILDER_TOKEN="t" * 32,
                                IDF_CCACHE_ENABLE="1", CCACHE_DISABLE="0"):
                    if jobs is None:
                        os.environ.pop("BUILDER_JOBS", None)
                    else:
                        os.environ["BUILDER_JOBS"] = jobs
                    env = compiler_environment()
                    self.assertNotIn("FIRMWARE_BUILDER_TOKEN", env)
                    self.assertEqual(env["CMAKE_BUILD_PARALLEL_LEVEL"], jobs or "1")
                    self.assertEqual(env["CCACHE_DISABLE"], "1")
                    self.assertEqual(env["IDF_CCACHE_ENABLE"], "0")
                    args = subprocess.check_output(["ninja", "-C", "folder name", "all"], env=env, text=True)
                    self.assertEqual(args.splitlines(), ["-j", jobs or "1", "-C", "folder name", "all"])
        for jobs in ("0", "9", "2 -v", "-1", ""):
            with patch.dict(os.environ, BUILDER_JOBS=jobs), self.assertRaises(ValueError):
                compiler_environment()

    def test_single_build_streams_matching_binary_and_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source"
            (source / "main").mkdir(parents=True)
            artifact = root / "test.zip"
            value = request("esp32s3")
            data = bytes(range(256)) * 1024 + b"last chunk"

            def fixture(command, project):
                self.assertEqual(command, ["idf.py", "-G", "Ninja", "-D", "IDF_TARGET=esp32s3",
                                           "-D", "COMPONENTS=main", "merge-bin", "-o", "firmware.bin", "-f", "raw"])
                header = project / "main" / "generated_config.h"
                self.assertEqual(header.stat().st_mode & 0o777, 0o600)
                self.assertEqual(header.read_text(), configuration_header(value))
                (project / "build").mkdir()
                (project / "build" / "firmware.bin").write_bytes(data)

            with patch("server.compile_command", side_effect=fixture) as build, \
                    patch.object(Path, "read_bytes", side_effect=AssertionError("unbounded read")):
                compile_firmware(value, artifact, source)
            build.assert_called_once()
            self.assertFalse(build.call_args.args[1].exists())
            self.assertEqual(artifact.stat().st_mode & 0o777, 0o600)
            with zipfile.ZipFile(artifact) as output:
                self.assertEqual(set(output.namelist()), {"manifest.json", "firmware.bin", "FLASHEN.md"})
                self.assertEqual(output.read("firmware.bin"), data)
                manifest = json.loads(output.read("manifest.json"))
                self.assertEqual(manifest["sha256"], hashlib.sha256(data).hexdigest())
                for key in ("wifi", "mqtt"):
                    self.assertNotIn(value[key]["password"].encode(), output.read("manifest.json"))


class StoreTests(unittest.TestCase):
    def test_worker_serializes_builds_and_returns_only_generic_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            order = []
            entered = threading.Event()
            release = threading.Event()
            first, second = request(), request()
            def compile_fixture(value, archive, _source):
                order.append(value["id"])
                if value["id"] == first["id"]:
                    entered.set()
                    self.assertTrue(release.wait(3))
                    archive.write_bytes(b"artifact")
                else:
                    raise RuntimeError("private-password-in-compiler-error")
            store = BuildStore(Path(directory), Path(directory), compiler=compile_fixture)
            store.submit(copy.deepcopy(first))
            self.assertTrue(entered.wait(3))
            store.submit(copy.deepcopy(second))
            self.assertEqual(store.get(first["id"])["status"], "BUILDING")
            self.assertEqual(store.get(second["id"])["status"], "QUEUED")
            self.assertEqual(order, [first["id"]])
            for identifier in (first["id"], second["id"]):
                with self.assertRaises(BuildPendingError):
                    store.delete(identifier)
            release.set()
            store.queue.join()
            self.assertFalse(store.jobs)
            self.assertEqual(order, [first["id"], second["id"]])
            self.assertEqual(store.get(first["id"])["status"], "READY")
            failed = store.get(second["id"])
            self.assertEqual(failed["status"], "FAILED")
            self.assertNotIn("private-password", failed["errorMessage"])

    def test_http_delete_is_authenticated_terminal_only_idempotent_and_secret_free(self):
        with tempfile.TemporaryDirectory() as directory:
            store = BuildStore(Path(directory), Path(directory), start_worker=False)
            states = {}
            for status in ("QUEUED", "BUILDING", "READY", "FAILED"):
                value = request()
                store.submit(value)
                store.jobs[value["id"]].update(status=status)
                store.persist(store.jobs[value["id"]])
                store.archive(value["id"]).write_bytes(b"private-artifact")
                states[status] = value["id"]
            server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(store, "t" * 32))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            def send(method, identifier, auth=True):
                connection = http.client.HTTPConnection(*server.server_address, timeout=3)
                headers = {"Authorization": "Bearer " + "t" * 32} if auth else {}
                connection.request(method, "/builds/" + identifier, headers=headers)
                response = connection.getresponse()
                result = response.status, response.read()
                connection.close()
                return result
            logs = io.StringIO()
            try:
                with contextlib.redirect_stderr(logs):
                    self.assertEqual(send("DELETE", states["READY"], auth=False)[0], 401)
                    self.assertTrue(store.archive(states["READY"]).is_file())
                    original_unlink = Path.unlink
                    def fail_state_removal(path, *args, **kwargs):
                        if path.name == f"{states['READY']}.json":
                            raise PermissionError("private-credential-in-error")
                        return original_unlink(path, *args, **kwargs)
                    with patch.object(Path, "unlink", fail_state_removal):
                        status, body = send("DELETE", states["READY"])
                        self.assertEqual(status, 503)
                        self.assertNotIn(b"private-credential", body)
                        self.assertIsNotNone(store.get(states["READY"]))
                    for status in ("QUEUED", "BUILDING"):
                        identifier = states[status]
                        self.assertEqual(send("DELETE", identifier)[0], 409)
                        self.assertEqual(store.get(identifier)["status"], status)
                        self.assertTrue(store.archive(identifier).is_file())
                        self.assertTrue((Path(directory) / f"{identifier}.json").is_file())
                    for status in ("READY", "FAILED"):
                        identifier = states[status]
                        self.assertEqual(send("DELETE", identifier), (204, b""))
                        self.assertEqual(send("DELETE", identifier), (204, b""))
                        self.assertEqual(send("GET", identifier)[0], 404)
                        self.assertIsNone(store.get(identifier))
                        self.assertFalse(store.archive(identifier).exists())
                        self.assertFalse((Path(directory) / f"{identifier}.json").exists())
                    self.assertEqual(send("DELETE", str(uuid.uuid4())), (204, b""))
                    self.assertEqual(send("DELETE", "not-a-uuid")[0], 400)
                    self.assertEqual(send("DELETE", "../outside")[0], 404)
                self.assertEqual(logs.getvalue(), "")
            finally:
                server.shutdown()
                server.server_close()

    def test_restart_preserves_artifacts_fails_pending_and_never_stores_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            store = BuildStore(Path(directory), Path(directory), start_worker=False)
            value = request()
            state = store.submit(value)
            self.assertEqual(state["status"], "QUEUED")
            self.assertEqual(store.submit(copy.deepcopy(value)), state)
            persisted = (Path(directory) / f"{value['id']}.json").read_text()
            self.assertNotIn(value["wifi"]["password"], persisted)
            self.assertNotIn(value["wifi"]["ssid"], persisted)
            self.assertNotIn(value["mqtt"]["password"], persisted)
            ready = request()
            store.submit(ready)
            store.jobs[ready["id"]].update(status="READY")
            store.persist(store.jobs[ready["id"]])
            store.archive(ready["id"]).write_bytes(b"artifact")
            restarted = BuildStore(Path(directory), Path(directory), start_worker=False)
            self.assertFalse(restarted.jobs)
            self.assertEqual(restarted.get(value["id"])["status"], "FAILED")
            self.assertEqual(restarted.get(ready["id"])["status"], "READY")
            self.assertEqual(restarted.submit(ready)["status"], "READY")
            self.assertTrue(restarted.queue.empty())
            self.assertEqual(restarted.archive(ready["id"]).read_bytes(), b"artifact")
            self.assertEqual((Path(directory) / f"{value['id']}.json").stat().st_mode & 0o777, 0o600)

    def test_http_authorization_bounded_requests_and_idempotent_submission(self):
        with tempfile.TemporaryDirectory() as directory:
            store = BuildStore(Path(directory), Path(directory), start_worker=False)
            server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(store, "t" * 32))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            def send(method, path, payload=None, auth=True):
                connection = http.client.HTTPConnection(*server.server_address, timeout=3)
                headers = {"Content-Type": "application/json"}
                if auth:
                    headers["Authorization"] = "Bearer " + "t" * 32
                connection.request(method, path, json.dumps(payload) if payload is not None else None, headers)
                response = connection.getresponse()
                result = response.status, json.loads(response.read())
                connection.close()
                return result
            try:
                self.assertEqual(send("GET", "/health", auth=False), (200, {"status": "ok"}))
                self.assertEqual(send("GET", "/builds/" + str(uuid.uuid4()), auth=False)[0], 401)
                value = request()
                self.assertEqual(send("POST", "/builds", value)[0], 202)
                self.assertEqual(send("POST", "/builds", value)[1]["status"], "QUEUED")
                self.assertEqual(send("GET", "/builds/" + value["id"])[1]["status"], "QUEUED")
                self.assertEqual(send("GET", "/builds/" + value["id"] + "/download")[0], 409)
                self.assertEqual(send("POST", "/builds", {"oversized": "x" * 20000})[0], 400)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()

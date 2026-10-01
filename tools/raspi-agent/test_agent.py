import importlib.util
import http.client
import json
import os
from pathlib import Path
import tempfile
import socket
import threading
from types import SimpleNamespace
import unittest

spec = importlib.util.spec_from_file_location("growboss_host_agent", Path(__file__).with_name("agent.py"))
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


class FakeNetworkManager:
    def __init__(self, connection="--", alternate=False, fail_up=False):
        self.connection = connection
        self.alternate = alternate
        self.fail_up = fail_up
        self.calls = []

    def __call__(self, arguments, **_options):
        self.calls.append(arguments)
        text = ""
        code = 0
        if "WIFI-PROPERTIES.AP" in arguments:
            text = "yes"
        elif "GENERAL.CONNECTION" in arguments:
            text = self.connection
            if arguments[arguments.index("--escape") + 1] != "no":
                text = text.replace("\\", "\\\\").replace(":", "\\:")
        elif "DEVICE,TYPE,STATE" in arguments:
            text = "wlan0:wifi:connected\n" + ("eth0:ethernet:connected\n" if self.alternate else "")
        elif "up" in arguments:
            if "uuid" in arguments and self.fail_up:
                code = 1
            elif "uuid" in arguments:
                self.connection = "Growboss-Hotspot"
            elif "id" in arguments:
                self.connection = arguments[arguments.index("id") + 1]
        return SimpleNamespace(returncode=code, stdout=text, stderr="")


class HotspotTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.profile = Path(self.directory.name) / "growboss.nmconnection"

    def tearDown(self):
        self.directory.cleanup()

    def test_rejects_injection_before_network_mutation(self):
        runner = FakeNetworkManager()
        manager = agent.HotspotManager(profile=self.profile, runner=runner)
        for value in [{"ssid": "ok\n[connection]", "password": "longpassword"},
                      {"ssid": "Growboss", "password": "pw\nkey=value"},
                      {"ssid": "x" * 33, "password": "longpassword"},
                      {"ssid": "ok", "password": "longpassword", "interface": "other"}]:
            with self.assertRaises(agent.AgentError):
                manager.configure(value)
        self.assertEqual(runner.calls, [])
        self.assertFalse(self.profile.exists())

    def test_wont_disconnect_the_only_management_wifi(self):
        runner = FakeNetworkManager(connection="HomeWiFi")
        manager = agent.HotspotManager(profile=self.profile, runner=runner)
        self.assertFalse(manager.status()["available"])
        with self.assertRaises(agent.AgentError):
            manager.configure({"ssid": "Growboss", "password": "longpassword"})
        self.assertFalse(self.profile.exists())
        self.assertFalse(any("up" in call for call in runner.calls))

    def test_configures_and_preserves_secrets_outside_command_arguments(self):
        runner = FakeNetworkManager(connection="HomeWiFi", alternate=True)
        manager = agent.HotspotManager(profile=self.profile, runner=runner)
        value = {"ssid": " Growboss; Garden ", "password": "password\\with spaces"}
        self.assertEqual(manager.configure(value), {**value, "address": "192.168.50.1"})
        self.assertEqual(manager.credentials(), {**value, "address": "192.168.50.1"})
        self.assertTrue(manager.status()["active"])
        self.assertEqual(os.stat(self.profile).st_mode & 0o777, 0o600)
        self.assertNotIn(value["password"], str(runner.calls))
        self.assertIn("method=shared", self.profile.read_text())

    def test_rolls_back_failed_update_and_restores_existing_connection(self):
        self.profile.write_text("previous private profile")
        runner = FakeNetworkManager(connection="HomeWiFi", alternate=True, fail_up=True)
        manager = agent.HotspotManager(profile=self.profile, runner=runner)
        with self.assertRaises(agent.AgentError):
            manager.configure({"ssid": "Growboss", "password": "longpassword"})
        self.assertEqual(self.profile.read_text(), "previous private profile")
        self.assertEqual(runner.connection, "HomeWiFi")
        self.assertEqual(os.stat(self.profile).st_mode & 0o777, 0o600)

    def test_rollback_restores_connection_names_with_colons_and_backslashes(self):
        connection = "Home:WiFi\\backup"
        runner = FakeNetworkManager(connection=connection, alternate=True, fail_up=True)
        manager = agent.HotspotManager(profile=self.profile, runner=runner)
        with self.assertRaises(agent.AgentError):
            manager.configure({"ssid": "Growboss", "password": "longpassword"})
        self.assertEqual(runner.connection, connection)
        restored = [call for call in runner.calls if "up" in call and "id" in call]
        self.assertEqual(restored[0][restored[0].index("id") + 1], connection)

    def test_unavailable_network_manager_is_explicit(self):
        def unavailable(*_args, **_kwargs):
            raise FileNotFoundError()
        manager = agent.HotspotManager(profile=self.profile, runner=unavailable)
        self.assertEqual(manager.status()["message"], "NetworkManager ist nicht erreichbar.")
        with self.assertRaises(agent.AgentError):
            manager.credentials()


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__('localhost', timeout=3)
        self.path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class HostBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.socket = Path(self.directory.name) / 'agent.sock'
        self.manager = agent.HotspotManager(profile=Path(self.directory.name) / 'profile', runner=FakeNetworkManager())
        self.token = 'a' * 64
        self.server = agent.UnixHTTPServer(str(self.socket), agent.create_handler(self.manager, self.token))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.directory.cleanup()

    def call(self, path, value=None, authenticated=True):
        connection = UnixConnection(self.socket)
        headers = {'Authorization': 'Bearer ' + self.token} if authenticated else {}
        body = None if value is None else json.dumps(value)
        connection.request('GET' if body is None else 'POST', path, body=body, headers=headers)
        response = connection.getresponse()
        result = response.status, dict(response.getheaders()), json.loads(response.read())
        connection.close()
        return result

    def test_status_and_credentials_require_private_unix_authentication(self):
        self.assertEqual(self.call('/status', authenticated=False)[0], 401)
        self.assertEqual(self.call('/hotspot/credentials', authenticated=False)[0], 401)
        status, headers, result = self.call('/status')
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertTrue(result['available'])
        self.assertNotIn('password', result)

    def test_configuration_roundtrip_keeps_secret_out_of_public_status(self):
        value = {'ssid': 'Growboss QA', 'password': 'private-test-password'}
        status, _headers, credentials = self.call('/hotspot', value)
        self.assertEqual(status, 200)
        self.assertEqual(credentials['password'], value['password'])
        self.assertEqual(self.call('/hotspot/credentials')[2], credentials)
        self.assertNotIn(value['password'], json.dumps(self.call('/status')[2]))
        self.assertEqual(self.call('/hotspot', {'ssid': 'invalid', 'password': 'short'})[0], 400)


if __name__ == "__main__":
    unittest.main()

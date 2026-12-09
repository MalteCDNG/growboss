import configparser
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from install_ingress import build_units, install_units, published_ports


PORTS = {"web": 3000, "grafana": 3002, "mqtt": 1883}
PROXY = "/usr/lib/systemd/systemd-socket-proxyd"


class IngressTest(unittest.TestCase):
    def test_uses_compose_ports_and_defaults(self):
        config = ["WEB_PORT=8030\n", "MQTT_PORT=2883\n", "GRAFANA_PORT=\n", "BIND_ADDRESS=0.0.0.0\n"]
        self.assertEqual(published_ports(config), {"web": 8030, "grafana": 3002, "mqtt": 2883})
        with self.assertRaisesRegex(ValueError, "WEB_PORT"):
            published_ports(["WEB_PORT=invalid\n"])

    def test_listener_matrix_uses_devices_and_private_destinations(self):
        units = build_units("lan-1", "wlan0", PORTS, PROXY)
        expected = {
            "web": ("lan-1", "0.0.0.0:3000", "127.0.0.1:13000"),
            "grafana": ("lan-1", "0.0.0.0:3002", "127.0.0.1:13002"),
            "mqtt": ("wlan0", "192.168.50.1:1883", "127.0.0.1:11883"),
        }
        self.assertEqual(len(units), len(expected))
        for name, (device, public, private) in expected.items():
            with self.subTest(name=name):
                _, socket, service = units[f"growboss-{name}-ingress"]
                parsed = configparser.ConfigParser()
                parsed.read_string(socket)
                self.assertEqual(parsed["Socket"]["BindToDevice"], device)
                self.assertEqual(parsed["Socket"]["ListenStream"], public)
                self.assertEqual(parsed["Socket"].getboolean("FreeBind"), name == "mqtt")
                device_unit = "wlan0" if name == "mqtt" else r"lan\x2d1"
                self.assertEqual(parsed["Install"]["WantedBy"], f"sys-subsystem-net-devices-{device_unit}.device")
                parsed.read_string(service)
                self.assertEqual(parsed["Service"]["ExecStart"], f"{PROXY} {private}")

    def test_invalid_configuration_is_rejected(self):
        for ethernet, wifi, web in [
            ("wlan0", "wlan0", 3000), ("lo", "wlan0", 3000), ("eth0", "wlan0\n", 3000),
            ("eth0", "wlan0", 3002), ("eth0", "wlan0", 11883), ("eth0", "wlan0", 65536),
        ]:
            with self.subTest(ethernet=ethernet, wifi=wifi, web=web), self.assertRaises(ValueError):
                build_units(ethernet, wifi, {**PORTS, "web": web}, PROXY)

    @patch("install_ingress.subprocess.run")
    def test_reinstall_rebinds_only_changed_listeners_and_allows_missing_wifi(self, run):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            (directory / "eth0").mkdir()
            units = build_units("eth0", "wlan0", PORTS, PROXY)
            install_units(units, directory, directory)
            commands = [call.args[0] for call in run.call_args_list]
            self.assertIn(["systemctl", "start", "growboss-web-ingress.socket"], commands)
            self.assertNotIn(["systemctl", "start", "growboss-mqtt-ingress.socket"], commands)
            self.assertTrue((directory / "growboss-mqtt-ingress.socket").is_file())
            run.reset_mock()
            install_units(units, directory, directory)
            self.assertFalse(any(call.args[0][1] == "stop" for call in run.call_args_list))
            run.reset_mock()
            changed = build_units("eth0", "wifi1", PORTS, PROXY)
            install_units(changed, directory, directory)
            stops = [call.args[0] for call in run.call_args_list if call.args[0][1] == "stop"]
            self.assertEqual(stops, [["systemctl", "stop", "growboss-mqtt-ingress.service", "growboss-mqtt-ingress.socket"]])
            self.assertIn("BindToDevice=wifi1", (directory / "growboss-mqtt-ingress.socket").read_text())

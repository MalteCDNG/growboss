"""Verify the rendered Compose port mappings without starting Docker services."""
import json
import os
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[2]


class ComposeNetworkTest(unittest.TestCase):
    def check_network(self, expected, override=None, **settings):
        command = ['docker', 'compose', '--env-file', '.env.example', '-f', 'docker-compose.yml']
        if override:
            command.extend(['-f', override])
        command.extend(['--profile', 'simulator', 'config', '--format', 'json'])
        # Older installations may still have the original wildcard bindings.
        system_keys = ('PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'PROGRAMFILES',
                       'PROGRAMDATA', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP')
        env = {key: os.environ[key] for key in system_keys if key in os.environ}
        env.update(BIND_ADDRESS='0.0.0.0', MQTT_BIND_ADDRESS='0.0.0.0', **settings)
        result = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, check=True)
        services = json.loads(result.stdout)['services']
        mappings = []
        for name, service in services.items():
            self.assertNotEqual(service.get('network_mode'), 'host', name)
            for port in service.get('ports', []):
                self.assertEqual(port.get('host_ip'), '127.0.0.1', name)
                self.assertEqual(port['protocol'], 'tcp', name)
                mappings.append((name.removeprefix('growboss-'), int(port['published']), port['target']))
        self.assertCountEqual(mappings, expected)
        self.assertEqual(services['growboss-api']['environment']['NODE_MQTT_PORT'],
                         settings.get('MQTT_PORT', '1883'))

    def test_default_only_publishes_the_local_dashboards(self):
        self.check_network([('web', 3000, 3000), ('grafana', 3002, 3000)])

    def test_pi_uses_fixed_local_backends_independent_of_public_ports(self):
        self.check_network([('web', 13000, 3000), ('grafana', 13002, 3000), ('mqtt', 11883, 1883)],
                           'docker-compose.pi.yml', WEB_PORT='8000', GRAFANA_PORT='8002', MQTT_PORT='8883')

    def test_development_exposes_the_requested_loopback_ports(self):
        self.check_network([('web', 3000, 3000), ('grafana', 3002, 3000), ('mqtt', 2883, 1883),
                            ('api', 4001, 3001), ('db', 5433, 5432), ('prometheus', 9091, 9090),
                            ('firmware-builder', 4012, 3012)],
                           'docker-compose.dev.yml', MQTT_PORT='2883', API_PORT='4001', DB_PORT='5433',
                           PROMETHEUS_PORT='9091', FIRMWARE_BUILDER_PORT='4012')


if __name__ == '__main__':
    unittest.main()

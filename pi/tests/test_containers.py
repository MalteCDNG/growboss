"""Check rendered Compose config and credentials without touching the Docker daemon."""
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

PI = Path(__file__).resolve().parents[1]


class Containers(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        shutil.copytree(PI / 'docker', self.root / 'docker', ignore=shutil.ignore_patterns('.env*'))
        self.secrets = self.root / 'docker/.env'
        self.initialize()

    def initialize(self):
        return subprocess.run(['python3', '-IB', self.root / 'docker/init-env.py'],
                              cwd=self.root, check=True, capture_output=True, text=True)

    def test_credentials(self):
        self.assertEqual(stat.S_IMODE(self.secrets.stat().st_mode), 0o600)
        original = self.secrets.read_bytes()
        result = self.initialize()
        self.assertEqual(self.secrets.read_bytes(), original)
        values = dict(line.split('=', 1) for line in original.decode().splitlines())
        self.assertEqual(set(values), {'PI_MQTT_PASSWORD', 'PI_BUILDER_TOKEN'})
        self.assertEqual(len(set(values.values())), 2)
        for value in values.values():
            self.assertRegex(value, r'^[0-9a-f]{64}$')
            self.assertNotIn(value, result.stdout + result.stderr)
        self.secrets.chmod(0o644)
        with self.assertRaises(subprocess.CalledProcessError):
            self.initialize()
        self.assertEqual(self.secrets.read_bytes(), original)

    def compose(self, *args):
        env = {k: os.environ[k] for k in ('HOME', 'PATH') if k in os.environ}
        output = subprocess.check_output(['docker', 'compose', *args, 'config', '--format', 'json'],
                                         env=env, cwd=self.root / 'docker')
        return json.loads(output)['services']

    @unittest.skipUnless(shutil.which('docker'), 'Docker Compose not installed')
    def test_compose(self):
        base = self.compose()
        self.assertEqual(set(base), {'controller', 'mqtt'})
        self.assertTrue(base['controller']['read_only'])
        self.assertEqual(base['controller']['cap_drop'], ['ALL'])
        self.assertEqual(base['mqtt']['environment']['MQTT_MANAGED_ONLY'], '1')
        self.assertNotIn('MQTT_NODE_PASSWORD', base['mqtt']['environment'])
        self.assertTrue(base['controller']['environment']['MQTT_PASSWORD'] ==
                        base['mqtt']['environment']['MQTT_PASSWORD'])
        services = self.compose('--profile', 'firmware')
        self.assertEqual(set(services), {'controller', 'mqtt', 'builder'})
        self.assertEqual(services['builder']['environment']['BUILDER_JOBS'], '1')
        ports = []
        for name, service in services.items():
            self.assertFalse(service.get('privileged', False))
            for mount in service.get('volumes', []):
                self.assertEqual(mount['type'], 'volume')
            for port in service.get('ports', []):
                self.assertEqual(port['host_ip'], '127.0.0.1')
                ports.append((name, int(port['published']), port['target']))
        self.assertCountEqual(ports, [('controller', 13000, 3000), ('mqtt', 11883, 1883)])

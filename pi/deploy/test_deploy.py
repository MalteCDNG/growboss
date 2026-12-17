"""Offline unit checks and an optional isolated loopback Mosquitto smoke test."""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import socket
import stat
import subprocess
import tempfile
import threading
import time
import unittest

import credentials
import ingress

try:
    import paho.mqtt.client as mqtt
except ImportError:
    mqtt = None

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent if (HERE.parent / 'tools').exists() else HERE.parents[1]
HASHER = shutil.which('mosquitto_passwd')
BROKER = shutil.which('mosquitto')
API, SECRET = 'growboss', 'x' * 64
KEY, NODE_SECRET = 'GB-01', 'y' * 64


class Deployment(unittest.TestCase):
    def test_release_architecture(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp, 'controller')
            for machine, system, cpu in [(183, 'arm64', 'aarch64'), (40, 'armhf', 'armv7l')]:
                binary.write_bytes(b'\x7fELF\x01\x01' + bytes(12) + machine.to_bytes(2, 'little'))
                ingress.check_architecture(binary, system, cpu)
                other = 'arm64' if system == 'armhf' else 'armhf'
                with self.assertRaises(ValueError):
                    ingress.check_architecture(binary, other, 'aarch64')
                with self.assertRaises(ValueError):
                    ingress.check_architecture(binary, system, 'armv6l')

    def test_ingress(self):
        sockets = ingress.build(PROJECT, 'en-1', 'wlan0')
        self.assertEqual(len(sockets), 2)
        for role, interface, listener, backend in [
            ('mqtt', 'wlan0', '192.168.50.1:1883', '127.0.0.1:11883'),
            ('web', 'en-1', '0.0.0.0:3000', '127.0.0.1:13000'),
        ]:
            base = f'growboss-pi-{role}-ingress'
            _, unit, proxy = sockets[base]
            self.assertIn(f'ListenStream={listener}\nBindToDevice={interface}\n', unit)
            self.assertIn(f'BindsTo={base}.socket\n', proxy)
            self.assertIn(f' {backend}\n', proxy)
        for invalid in ('eth0\n', 'wlan0', 'lo', '../foo'):
            with self.assertRaises(ValueError):
                ingress.build(PROJECT, invalid, 'wlan0')

    @unittest.skipUnless(os.getenv('RUN_SYSTEMD_TEST') == '1', 'optional socket activation test')
    def test_hotspot_adapter(self):
        # Reproduce StandardInput=socket without invoking nmcli. The authorized
        # request targets an unknown path and must reach the authenticated 404.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            token = root / 'token'
            token.write_text('a' * 64)
            shutil.copyfile(PROJECT / 'tools/raspi-agent/agent.py', root / 'agent.py')
            wrapper = root / 'host_request.py'
            wrapper.write_text((HERE / 'host_request.py').read_text().replace(
                '/etc/growboss-pi-host/token', str(token)))
            for secret, expected in [('a' * 64, b'404'), ('incorrect', b'401')]:
                server, client = socket.socketpair()
                with server, client:
                    client.settimeout(3)
                    client.sendall(('GET /test HTTP/1.1\r\nHost: localhost\r\n'
                                    f'Authorization: Bearer {secret}\r\nConnection: close\r\n\r\n').encode())
                    subprocess.run(['/usr/bin/python3', '-IB', wrapper], stdin=server, check=True,
                                   env={'GROWBOSS_WIFI_INTERFACE': 'wlan0'}, timeout=4)
                    self.assertEqual(client.recv(1024).split()[1], expected)

    @unittest.skipUnless(shutil.which('systemd-analyze') and os.getenv('RUN_SYSTEMD_TEST') == '1',
                         'optional systemd-analyze check')
    def test_systemd(self):
        # The target paths do not exist on a development machine. Verify the
        # exact dependency graph with executable placeholders, without installing.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for unit in (HERE / 'units').iterdir():
                data = unit.read_text()
                data = data.replace('/usr/sbin/mosquitto ', '/usr/bin/true ')
                data = data.replace('ExecStart=/opt/growboss-pi/growboss-pi',
                                    'ExecStart=/usr/bin/true')
                (root / unit.name).write_text(data)
            for base, (_, socket_unit, service) in ingress.build(PROJECT, 'eth0', 'wlan0').items():
                (root / (base + '.socket')).write_text(socket_unit)
                (root / (base + '.service')).write_text(service)
            result = subprocess.run(['systemd-analyze', 'verify', *root.glob('*')],
                                    text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn('Unknown', result.stderr)

    def test_package(self):
        subprocess.run(['sh', '-n', HERE / 'install.sh'], check=True)
        self.assertIn('PathChanged=/var/lib/growboss-pi/nodes',
                      (HERE / 'units/growboss-pi-nodes.path').read_text())
        self.assertIn('restart growboss-pi-mqtt.service',
                      (HERE / 'units/growboss-pi-nodes.service').read_text())
        self.assertIn('Requires=growboss-pi-credentials.service',
                      (HERE / 'units/growboss-pi-mqtt.service').read_text())


@unittest.skipUnless(HASHER, 'requires mosquitto_passwd on PATH')
class Credentials(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.nodes = self.root / 'nodes'
        self.nodes.mkdir()
        self.key = self.nodes / KEY
        self.key.write_text(NODE_SECRET + '\n')
        self.key.chmod(0o600)

    def update(self):
        credentials.generate(self.nodes, self.root, API, SECRET, HASHER)

    def test_generate_and_revoke(self):
        (self.nodes / '.ignored.tmp').write_text('not a password')
        self.update()
        passwords = self.root / 'passwords'
        contents = passwords.read_text()
        self.assertNotIn(SECRET, contents)
        self.assertNotIn(NODE_SECRET, contents)
        self.assertEqual(stat.S_IMODE(passwords.stat().st_mode), 0o640)
        self.assertIn('user GB-01\ntopic write growboss/nodes/GB-01/status', (self.root / 'acl').read_text())
        self.assertIn('topic read growboss/nodes/GB-01/commands', (self.root / 'acl').read_text())
        self.key.rename(self.nodes / '.revoked')
        self.update()
        self.assertNotIn(KEY, passwords.read_text())
        self.assertNotIn(KEY, (self.root / 'acl').read_text())

    def test_unsafe_inputs_do_not_replace_hashes(self):
        self.update()
        before = (self.root / 'passwords').read_bytes()
        self.key.chmod(0o644)
        with self.assertRaises(ValueError):
            self.update()
        self.key.chmod(0o600)
        self.key.write_text(NODE_SECRET + '\ninjected:password')
        with self.assertRaises(ValueError):
            self.update()
        self.key.unlink()
        self.key.symlink_to(self.root / 'passwords')
        with self.assertRaises(OSError):
            self.update()
        self.key.unlink()
        for path in (self.nodes / '+', self.nodes / 'growboss', self.nodes / 'a\nuser evil'):
            path.write_text(NODE_SECRET)
            path.chmod(0o600)
            with self.assertRaises(ValueError):
                self.update()
            path.unlink()
        self.assertEqual(before, (self.root / 'passwords').read_bytes())

    @contextmanager
    def broker(self):
        self.update()
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        text = (HERE / 'mosquitto.conf').read_text()
        conf = self.root / 'mosquitto.conf'
        conf.write_text(text.replace('11883', str(port)).replace('/run/growboss-pi-auth', str(self.root)))
        proc = subprocess.Popen([BROKER, '-c', conf])
        self.clients = []
        try:
            for _ in range(80):
                self.assertIsNone(proc.poll())
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=.2):
                        break
                except ConnectionRefusedError:
                    time.sleep(.025)
            yield port
        finally:
            for client in self.clients:
                client.disconnect()
                client.loop_stop()
            proc.terminate()
            proc.wait(timeout=5)

    def connect(self, port, user, password, success=True):
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5,
                             reconnect_on_failure=False)
        self.clients.append(client)
        result = []
        ready = threading.Event()

        def accepted(_client, _userdata, _flags, reason, _props):
            result.append(not reason.is_failure)
            ready.set()

        client.on_connect = accepted
        client.username_pw_set(user, password)
        client.connect('127.0.0.1', port, 30)
        client.loop_start()
        self.assertTrue(ready.wait(3))
        self.assertEqual(result, [success])
        return client

    @unittest.skipUnless(BROKER and mqtt and os.getenv('RUN_MQTT_TEST') == '1',
                         'requires mosquitto, paho-mqtt 2 and RUN_MQTT_TEST=1')
    def test_broker(self):
        with self.broker() as port:
            self.connect(port, KEY, 'incorrect', False)
            api = self.connect(port, API, SECRET)
            node = self.connect(port, KEY, NODE_SECRET)
            for client, topic, allowed in [
                (node, 'GB-01/status', True), (node, 'GB-02/status', False),
                (node, 'GB-01/commands', False), (api, 'GB-01/commands', True),
                (api, 'GB-01/status', False),
            ]:
                ready = threading.Event()
                result = []

                def published(_client, _userdata, _mid, reason, _props):
                    result.append(not reason.is_failure)
                    ready.set()

                client.on_publish = published
                client.publish('growboss/nodes/' + topic, b'{}', qos=1)
                self.assertTrue(ready.wait(3), topic)
                self.assertEqual(result, [allowed], topic)
        self.key.unlink()
        with self.broker() as port:
            self.connect(port, API, SECRET)
            self.connect(port, KEY, NODE_SECRET, False)


if __name__ == '__main__':
    unittest.main()

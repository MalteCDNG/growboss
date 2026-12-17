"""Exercise an isolated controller and local broker, never a production installation."""
import argparse
from datetime import datetime, timezone, timedelta
import http.client
import json
import os
from pathlib import Path
import queue
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

import paho.mqtt.client as mqtt

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'deploy'))
from credentials import generate


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def eventually(fn, seconds=10):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            if value := fn():
                return value
        except (ConnectionError, TimeoutError):
            pass
        time.sleep(0.05)
    raise AssertionError(f'timed out at line {fn.__code__.co_firstlineno}')


def run(directory, binary, runner):
    broker_port = free_port()
    web_port = free_port()
    api_password, node_password = secrets.token_hex(32), secrets.token_hex(32)
    nodes = directory / 'nodes'
    nodes.mkdir(mode=0o700)
    node_key = 'GB-01'
    node_file = nodes / node_key
    node_file.write_text(node_password)
    node_file.chmod(0o600)
    second = nodes / 'GB-02'
    second.write_text(node_password)
    second.chmod(0o600)
    generate(nodes, directory, 'growboss', api_password, shutil.which('mosquitto_passwd'))
    config = (ROOT / 'deploy/mosquitto.conf').read_text()
    conf = directory / 'broker.conf'
    conf.write_text(config.replace('/run/growboss-pi-auth', str(directory))
                    .replace('11883', str(broker_port)))
    db = directory / 'test.sqlite'

    def api(path, method='GET', body=None, expected=200):
        conn = http.client.HTTPConnection('127.0.0.1', web_port, timeout=5)
        try:
            conn.request(method, '/api/' + path,
                         json.dumps(body) if body is not None else None,
                         {'Content-Type': 'application/json'})
            response = conn.getresponse()
            data = response.read()
            assert response.status == expected, (method, path, response.status, data[:256])
            return json.loads(data) if data else None
        finally:
            conn.close()

    def start_controller():
        env = dict(PATH=os.environ['PATH'], GROWBOSS_DB=str(db),
                   GROWBOSS_BIND=f'127.0.0.1:{web_port}', GROWBOSS_WEB=str(ROOT / 'web/dist'),
                   MQTT_URL=f'mqtt://127.0.0.1:{broker_port}', MQTT_PASSWORD=api_password,
                   NODE_CREDENTIALS_DIR=str(nodes))
        return subprocess.Popen([*runner, str(binary)], env=env, cwd=directory)

    def start_broker():
        return subprocess.Popen(['mosquitto', '-c', conf], cwd=directory)

    def stop(process):
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)

    def memory():
        with open(f'/proc/{controller.pid}/status') as status:
            return {k: int(v.split()[0]) for k, v in
                    (line.split(':', 1) for line in status) if k in ('VmRSS', 'VmHWM')}

    subscribed = threading.Event()
    incoming = queue.Queue()
    topic = 'growboss/nodes/' + node_key + '/'
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5)
    client.username_pw_set(node_key, node_password)

    def connected(c, data, flags, reason, props):
        c.subscribe([(topic + 'config', 1), (topic + 'commands', 1)])

    client.on_connect = connected
    client.on_subscribe = lambda *_: subscribed.set()
    client.on_message = lambda c, u, msg: incoming.put(msg)

    def send(kind, value, retain=False):
        result = client.publish(topic + kind, json.dumps(value), qos=1, retain=retain)
        result.wait_for_publish(timeout=4)
        assert result.is_published()

    def receive(kind):
        message = incoming.get(timeout=5)
        assert message.topic == topic + kind and not message.retain and message.qos == 1
        assert 0 < message.properties.MessageExpiryInterval <= 5
        return json.loads(message.payload)

    status = dict(nodeId=node_key, status='ONLINE', firmwareVersion='test', uptimeSeconds=1,
                  capabilities=['irrigation.pump', 'lighting.light', 'irrigation.moisture',
                                'irrigation.water_level'])

    def telemetry(level, moisture=60, age=0):
        timestamp = (datetime.now(timezone.utc) - timedelta(seconds=age)).isoformat(timespec='milliseconds')
        return dict(nodeId=node_key, timestamp=timestamp, readings=[
            dict(deviceId='tank-01', measurement='water_level', unit='percent', value=level),
            dict(deviceId='soil-01', measurement='soil_moisture', unit='percent', value=moisture)])

    broker = controller = None
    try:
        broker = start_broker()
        controller = start_controller()
        eventually(lambda: api('health')['mqtt'] == 'connected')
        print('Idle KiB', memory())
        client.connect('127.0.0.1', broker_port)
        client.loop_start()
        assert subscribed.wait(5)
        send('status', status, True)
        send('status', {**status, 'nodeId': 'other'})
        time.sleep(0.15)
        assert api('nodes') == []
        send('status', status)
        assert 'timestamp' in receive('config')
        node = api('nodes')[0]
        assert node['status'] == 'ONLINE' and not any(d['enabled'] for d in node['devices'])
        plant = api('plants', 'POST', dict(name='Tomate', species='Tomate', nodeId=node['id']), 201)
        route = 'plants/' + plant['id'] + '/'
        def denied(code):
            response = api(route + 'irrigate', 'POST', {'amountMl': 50}, 409)
            assert response['error']['code'] == code, response

        denied('DEVICE_DISABLED')
        for d in node['devices']:
            changes = {'enabled': True}
            if d['type'] == 'irrigation.pump':
                changes['calibrationMlPerSecond'] = 10
            api('devices/' + d['id'], 'PATCH', changes)
        denied('TANK_STATUS_UNKNOWN')
        send('telemetry', telemetry(4))
        eventually(lambda: len(api(route + 'readings')) == 2)
        denied('TANK_EMPTY')
        sample = telemetry(85)
        send('telemetry', sample)
        send('telemetry', sample)
        eventually(lambda: len(api(route + 'readings')) == 4)
        event = api(route + 'irrigate', 'POST', {'amountMl': 50}, 202)
        msg = receive('commands')
        assert msg == dict(type='irrigation.dispense', commandId=event['commandId'],
                           payload={'amountMl': 50, 'maxDurationSeconds': 6})
        denied('COMMAND_PENDING')
        send('events', dict(type='irrigation.dispense.completed', commandId=msg['commandId'],
                            success=True, payload=dict(requestedMl=50, actualMl=50)))
        eventually(lambda: api(route + 'irrigation-events')[0]['status'] == 'COMPLETED')
        denied('COOLDOWN_ACTIVE')
        light = dict(on=True, brightnessPercent=32)
        api(route + 'light', 'PUT', light, 202)
        msg = receive('commands')
        assert msg['type'] == 'lighting.set' and msg['payload'] == light
        send('events', dict(type='lighting.set.completed', commandId=msg['commandId'],
                            success=True, payload=light))
        eventually(lambda: api('plants')[0]['lightState']['confirmedAt'])
        api('onboarding/complete', 'POST')
        print('After MQTT and REST KiB', memory())

        # Fill the isolated database while the app is stopped. A large history
        # must neither increase idle memory nor change the 2,000-sample limit.
        stop(controller)
        device = next(d for d in api_devices(db) if d[1] == 'soil-01')
        with sqlite3.connect(db) as connection:
            connection.execute("""WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL
                SELECT i+1 FROM seq WHERE i<50000) INSERT INTO readings
                SELECT lower(hex(randomblob(16))), ? - i*1000, ?, ?, 'soil_moisture', 42, 'percent'
                FROM seq""",
                (int(time.time() * 1000)-120000, node['id'], device[0]))
        controller = start_controller()
        eventually(lambda: api('health')['mqtt'] == 'connected')
        assert api('onboarding')['completed']
        assert api('nodes')[0]['status'] == 'OFFLINE'
        assert api('plants')[0]['lastIrrigation']['status'] == 'COMPLETED'
        print('After restart with 50,004 readings KiB', memory())
        for _ in range(10):
            values = api(route + 'readings?measurement=soil_moisture&limit=2000')
            assert len(values) == 2000 and values[0]['timestamp'] < values[-1]['timestamp']
        print('After 10 x 2,000 chart samples KiB', memory())
        send('status', status)
        receive('config')
        denied('COOLDOWN_ACTIVE')
        subscribed.clear()
        stop(broker)
        eventually(lambda: api('health')['mqtt'] == 'disconnected')
        broker = start_broker()
        eventually(lambda: api('health')['mqtt'] == 'connected')
        assert subscribed.wait(8)
        send('status', status)
        receive('config')
        assert incoming.empty()
        # A second device triggers one automatic watering. Simulate a broker
        # outage before the device result, then verify there is no replay.
        client.disconnect()
        client.loop_stop()
        subscribed.clear()
        node_key = 'GB-02'
        topic = 'growboss/nodes/' + node_key + '/'
        status['nodeId'] = node_key
        client.username_pw_set(node_key, node_password)
        client.connect('127.0.0.1', broker_port)
        client.loop_start()
        assert subscribed.wait(5)
        send('status', status)
        receive('config')
        other = next(n for n in api('nodes') if n['nodeKey'] == node_key)
        pump = next(d for d in other['devices'] if d['type'] == 'irrigation.pump')
        api('devices/' + pump['id'], 'PATCH', {'enabled': True, 'calibrationMlPerSecond': 10})
        second_plant = api('plants', 'POST', dict(name='Basilikum', species='Basilikum',
                                                  nodeId=other['id']), 201)
        route = 'plants/' + second_plant['id'] + '/'
        rule = dict(name='Boden', module='irrigation', cooldownSeconds=120,
                    condition=dict(measurement='soil_moisture', operator='lt', threshold=40),
                    action=dict(type='irrigation.dispense', amountMl=25))
        api(route + 'automation-rules', 'POST', rule, 201)
        sample = telemetry(90, 30)
        send('telemetry', sample)
        msg = receive('commands')
        assert msg['payload']['amountMl'] == 25
        send('telemetry', sample)
        assert api(route + 'irrigation-events')[0]['source'] == 'AUTOMATION'
        subscribed.clear()
        stop(broker)
        eventually(lambda: api('health')['mqtt'] == 'disconnected')
        broker = start_broker()
        eventually(lambda: api('health')['mqtt'] == 'connected')
        assert subscribed.wait(8)
        send('status', status)
        receive('config')
        send('telemetry', telemetry(80, 35))
        time.sleep(0.25)
        assert incoming.empty()
        assert len(api(route + 'irrigation-events')) == 1
        denied('COMMAND_PENDING')
        print('MQTT 5 / HTTP / SQLite / automation / reconnect OK')
    finally:
        client.disconnect()
        client.loop_stop()
        stop(controller)
        stop(broker)


def api_devices(db):
    with sqlite3.connect(db) as conn:
        return conn.execute('SELECT id, device_key FROM devices').fetchall()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('binary', type=Path)
    parser.add_argument('--runner', default=None)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp), args.binary.resolve(), [args.runner] if args.runner else [])

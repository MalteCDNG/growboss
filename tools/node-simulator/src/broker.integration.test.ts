import { randomUUID } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { topics } from '@growboss/contracts';

const enabled = process.env.RUN_INTEGRATION === '1';

describe.skipIf(!enabled)('real Mosquitto authentication and topic ACL', () => {
  let backend: MqttClient;
  let node: MqttClient;
  const nodeKey = process.env.INTEGRATION_NODE_KEY ?? 'GB-TEST';
  const mqttUrl = process.env.MQTT_URL ?? 'mqtt://localhost:1883';

  beforeAll(async () => {
    const connect = (username: string, password: string | undefined) =>
      mqtt.connectAsync(mqttUrl, {
        clientId: `growboss-acl-test-${randomUUID()}`,
        protocolVersion: 5,
        username,
        password,
        reconnectPeriod: 0,
        connectTimeout: 5000,
        clean: true,
      });
    backend = await connect(
      process.env.MQTT_USERNAME ?? 'growboss-backend',
      process.env.MQTT_PASSWORD,
    );
    node = await connect(nodeKey, process.env.TEST_NODE_PASSWORD ?? process.env.MQTT_NODE_PASSWORD);
    backend.on('error', () => undefined);
    node.on('error', () => undefined);
  });

  afterAll(async () => {
    await Promise.all([backend?.endAsync(), node?.endAsync()]);
  });

  it('rejects unauthenticated connections', async () => {
    await expect(
      mqtt.connectAsync(mqttUrl, {
        clientId: `growboss-anonymous-test-${randomUUID()}`,
        protocolVersion: 5,
        reconnectPeriod: 0,
        connectTimeout: 3000,
      }),
    ).rejects.toThrow();
  });

  it('allows backend commands and the node to publish to its own event topic', async () => {
    // Deliberately invalid application payloads keep this transport-only test
    // from executing physical commands or changing stored sensor values.
    await expect(
      backend.publishAsync(topics.config(nodeKey), '{}', { qos: 1 }),
    ).resolves.toBeDefined();
    await expect(
      node.publishAsync(topics.events(nodeKey), '{}', { qos: 1 }),
    ).resolves.toBeDefined();
    const subscriptions = await node.subscribeAsync(topics.commands(nodeKey), { qos: 1 });
    expect(subscriptions[0].qos).toBe(1);
  });

  it('rejects cross-node writes and node attempts to publish commands', async () => {
    await expect(
      node.publishAsync(topics.telemetry('GB-OTHER'), '{}', { qos: 1 }),
    ).rejects.toThrow();
    await expect(node.publishAsync(topics.commands(nodeKey), '{}', { qos: 1 })).rejects.toThrow();
  });

  it("delivers only that node's commands even if it subscribes to a different node", async () => {
    const received: string[] = [];
    const record = (topic: string) => {
      received.push(topic);
    };
    node.on('message', record);
    const own = topics.commands(nodeKey);
    const other = topics.commands('GB-OTHER');
    try {
      // Mosquitto can grant a subscription while enforcing read ACL on delivery.
      await node.subscribeAsync([own, other], { qos: 1 });
      await backend.publishAsync(own, '{}', { qos: 1 });
      await backend.publishAsync(other, '{}', { qos: 1 });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(received).toContain(own);
      expect(received).not.toContain(other);
    } finally {
      node.off('message', record);
      await node.unsubscribeAsync([own, other]);
    }
  });

  it('prevents the backend credential from impersonating sensor nodes', async () => {
    await expect(backend.publishAsync(topics.status(nodeKey), '{}', { qos: 1 })).rejects.toThrow();
    await expect(
      backend.publishAsync(topics.telemetry(nodeKey), '{}', { qos: 1 }),
    ).rejects.toThrow();
  });
});

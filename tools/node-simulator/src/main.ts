import mqtt from 'mqtt';
import { topics } from '@growboss/contracts';
import { parseOptions } from './options';
import { SimulatedNode } from './node';

function log(event: string, detail: Record<string, unknown> = {}): void {
  process.stdout.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), level: 'info', service: 'node-simulator', event, ...detail })}\n`,
  );
}

async function main(): Promise<void> {
  if (process.argv.slice(2).includes('--help')) {
    process.stdout.write(
      `Growboss ESP32 node simulator\n\n` +
        `Usage: pnpm node-simulator [options]\n\n` +
        `  --node KEY                  MQTT node key (default GB-01)\n` +
        `  --tank-empty                Publish an empty tank and refuse irrigation\n` +
        `  --offline                   Publish OFFLINE and disconnect\n` +
        `  --offline-after SECONDS     Disconnect after the given number of seconds\n` +
        `  --interval-ms MILLISECONDS  Telemetry interval (250–60000; default 5000)\n` +
        `  --moisture PERCENT          Initial soil moisture (0–100; default 48)\n` +
        `  --flow-ml-per-second RATE   Simulated pump calibration (1–100; default 20)\n` +
        `  --cooldown-seconds SECONDS  Local pump cooldown (0–10800; default 30)\n` +
        `  --help                      Show this help\n\n` +
        `Set MQTT_URL and MQTT_NODE_PASSWORD in .env. The MQTT username is the node key.\n`,
    );
    return;
  }
  const options = parseOptions(process.argv.slice(2), process.env);
  let interval: NodeJS.Timeout | undefined;
  let offlineTimer: NodeJS.Timeout | undefined;
  let closing = false;
  const node = new SimulatedNode(options, async (topic, payload, retain = false) => {
    await client.publishAsync(topic, payload, { qos: 1, retain });
  });
  const client = mqtt.connect(options.mqttUrl, {
    clientId: `growboss-simulator-${options.nodeKey}`,
    username: options.username,
    password: options.password,
    protocolVersion: 5,
    clean: true,
    reconnectPeriod: 2000,
    connectTimeout: 10000,
    will: {
      topic: topics.status(options.nodeKey),
      payload: Buffer.from(JSON.stringify(node.status('OFFLINE'))),
      qos: 1,
      retain: true,
    },
  });

  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    node.stop();
    clearInterval(interval);
    clearTimeout(offlineTimer);
    if (client.connected) {
      await client
        .publishAsync(topics.status(options.nodeKey), JSON.stringify(node.status('OFFLINE')), {
          qos: 1,
          retain: true,
        })
        .catch(() => undefined);
    }
    await client.endAsync();
    log('node_offline', { nodeId: options.nodeKey });
  };

  client.on('connect', () => {
    void (async () => {
      clearInterval(interval);
      if (options.offline) {
        await shutdown();
        return;
      }
      if (closing) return;
      node.resume();
      await client.subscribeAsync(topics.commands(options.nodeKey), { qos: 1 });
      await node.sendTelemetry();
      interval = setInterval(() => {
        void node
          .sendTelemetry()
          .catch(() => log('telemetry_publish_failed', { nodeId: options.nodeKey }));
      }, options.intervalMs);
      if (options.offlineAfterSeconds !== null && !offlineTimer) {
        offlineTimer = setTimeout(() => {
          void shutdown();
        }, options.offlineAfterSeconds * 1000);
      }
      log('node_online', { nodeId: options.nodeKey, tankEmpty: options.tankEmpty });
    })().catch(() => log('connection_setup_failed', { nodeId: options.nodeKey }));
  });
  client.on('message', (topic, payload, packet) => {
    if (topic !== topics.commands(options.nodeKey)) return;
    void node
      .receive(payload, packet.retain, packet.properties?.messageExpiryInterval ?? 5)
      .then((accepted) => {
        log(accepted ? 'command_result_sent' : 'command_rejected', { nodeId: options.nodeKey });
      })
      .catch(() => log('command_result_publish_failed', { nodeId: options.nodeKey }));
  });
  client.on('offline', () => {
    clearInterval(interval);
    node.stop();
    log('broker_disconnected', { nodeId: options.nodeKey });
  });
  client.on('error', () => log('mqtt_connection_error', { nodeId: options.nodeKey }));
  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Simulator startup failed.'}\n`);
  process.exitCode = 1;
});

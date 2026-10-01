import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Command, commandSchema, topics } from '@growboss/contracts';
import mqtt, { MqttClient } from 'mqtt';
import { ConfigService } from './config.service';
import { MetricsService } from './metrics.service';
import { StructuredLogger } from '../common/logging';
import { DomainError } from '../modules/irrigation/domain/safety';

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private client?: MqttClient;
  private handler?: (topic: string, payload: Buffer, retained: boolean) => Promise<void>;
  private inflight = 0;
  private destroyed = false;
  private retryTimer?: NodeJS.Timeout;
  private readonly subscriptions = new Set<string>();
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}
  get connected(): boolean {
    return this.client?.connected ?? false;
  }
  setHandler(handler: (topic: string, payload: Buffer, retained: boolean) => Promise<void>): void {
    this.handler = handler;
  }
  onModuleInit(): void {
    this.connectClient();
  }
  private connectClient(): void {
    if (this.destroyed) return;
    const config = this.config.value;
    const client = mqtt.connect(config.mqttUrl, {
      clientId: `growboss-api-${process.pid}`,
      username: config.mqttUsername,
      password: config.mqttPassword,
      clean: true,
      protocolVersion: 5,
      reconnectPeriod: 0,
      connectTimeout: 10000,
      queueQoSZero: false,
      properties: { sessionExpiryInterval: 0, maximumPacketSize: 65536 },
    });
    this.client = client;
    client.on('connect', () => {
      this.logger.event('info', 'mqtt', 'broker.connected');
      this.subscribeClient(client);
    });
    client.on('error', () => this.logger.event('error', 'mqtt', 'broker.error'));
    client.on('close', () => this.retireClient(client));
    client.on('message', (topic, payload, packet) => {
      if (!this.handler || payload.length > 65536 || this.inflight >= 128) {
        this.metrics.received.inc({ kind: 'unknown', result: 'dropped' });
        return;
      }
      this.inflight++;
      void this.handler(topic, payload, packet.retain)
        .catch(() => {
          this.logger.event('error', 'mqtt', 'message.processing_failed');
        })
        .finally(() => {
          this.inflight--;
        });
    });
  }
  private retireClient(client: MqttClient): void {
    if (client !== this.client) return;
    this.client = undefined;
    this.logger.event('warn', 'mqtt', 'broker.offline');
    // A fresh connection discards MQTT.js's QoS1 outgoing store. Commands whose
    // delivery became uncertain must never be replayed after reconnection.
    void client
      .endAsync(true)
      .catch(() => this.logger.event('error', 'mqtt', 'connection_cleanup.failed'));
    if (!this.destroyed) {
      this.retryTimer = setTimeout(() => this.connectClient(), 2000);
      this.retryTimer.unref();
    }
  }
  subscribe(topicFilters: string[]): void {
    for (const topic of topicFilters) this.subscriptions.add(topic);
    if (this.client?.connected) this.subscribeClient(this.client);
  }
  private subscribeClient(client: MqttClient): void {
    if (!this.subscriptions.size) return;
    client.subscribe([...this.subscriptions], { qos: 1 }, (error) => {
      if (error) this.logger.event('error', 'mqtt', 'subscribe.failed');
    });
  }
  async publishCommand(nodeKey: string, command: Command): Promise<void> {
    const valid = commandSchema.parse(command);
    if (!this.client?.connected)
      throw new DomainError('MQTT_PUBLISH_FAILED', 'The MQTT broker is unavailable.', 503);
    const client = this.client;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.retireClient(client);
        reject(
          new DomainError(
            'MQTT_PUBLISH_FAILED',
            'The broker did not acknowledge the command.',
            503,
          ),
        );
      }, 5000);
      client.publish(
        topics.commands(nodeKey),
        JSON.stringify(valid),
        {
          qos: 1,
          retain: false,
          properties: { messageExpiryInterval: 5 },
        },
        (error) => {
          clearTimeout(timeout);
          if (error)
            reject(
              new DomainError('MQTT_PUBLISH_FAILED', 'The command could not be published.', 503),
            );
          else resolve();
        },
      );
    });
    this.metrics.sent.inc({ type: command.type });
  }
  publishClock(nodeKey: string): void {
    if (!this.client?.connected) return;
    // Firmware consumes QoS1 configuration. A short MQTT5 expiry and a fresh
    // connection store keep clock updates from surviving a lost connection.
    this.client.publish(
      topics.config(nodeKey),
      JSON.stringify({ timestamp: new Date().toISOString() }),
      { qos: 1, retain: false, properties: { messageExpiryInterval: 5 } },
      (error) => {
        if (error) this.logger.event('warn', 'mqtt', 'clock.publish_failed', { nodeKey });
      },
    );
  }
  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.client) await this.client.endAsync(true);
  }
}

import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly requests = new Counter({
    name: 'growboss_api_requests_total',
    help: 'API requests',
    labelNames: ['method', 'route', 'status'],
    registers: [this.registry],
  });
  readonly duration = new Histogram({
    name: 'growboss_api_request_duration_seconds',
    help: 'API latency',
    labelNames: ['method', 'route'],
    registers: [this.registry],
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 5],
  });
  readonly received = new Counter({
    name: 'growboss_mqtt_messages_received_total',
    help: 'MQTT incoming messages',
    labelNames: ['kind', 'result'],
    registers: [this.registry],
  });
  readonly sent = new Counter({
    name: 'growboss_mqtt_messages_sent_total',
    help: 'MQTT published messages',
    labelNames: ['type'],
    registers: [this.registry],
  });
  readonly online = new Gauge({
    name: 'growboss_nodes_online',
    help: 'Online nodes',
    registers: [this.registry],
  });
  readonly readings = new Counter({
    name: 'growboss_sensor_readings_total',
    help: 'Persisted sensor readings',
    registers: [this.registry],
  });
  readonly irrigation = new Counter({
    name: 'growboss_irrigation_commands_total',
    help: 'Irrigation commands',
    labelNames: ['source'],
    registers: [this.registry],
  });
  readonly failures = new Counter({
    name: 'growboss_irrigation_failures_total',
    help: 'Irrigation failures',
    labelNames: ['reason'],
    registers: [this.registry],
  });
  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'growboss_' });
  }
}

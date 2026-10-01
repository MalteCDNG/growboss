import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  commandResultSchema,
  parseTopic,
  statusSchema,
  telemetrySchema,
  Telemetry,
  topicSubscriptions,
  nodeHardwareSchema,
} from '@growboss/contracts';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { MqttService } from '../../../infrastructure/mqtt.service';
import { MetricsService } from '../../../infrastructure/metrics.service';
import { ConfigService } from '../../../infrastructure/config.service';
import { RealtimeService } from '../../../infrastructure/realtime.service';
import { StructuredLogger } from '../../../common/logging';
import { IrrigationService } from '../../irrigation/application/irrigation.service';
import { AutomationService } from '../../irrigation/application/automation.service';
import { LightingService } from '../../lighting/application/lighting.service';
import { DomainError } from '../../irrigation/domain/safety';

const sensorTypes: Record<string, string> = {
  soil_moisture: 'irrigation.moisture',
  water_level: 'irrigation.water_level',
  temperature: 'climate.temperature',
  humidity: 'climate.humidity',
  ec: 'nutrients.ec',
  ph: 'nutrients.ph',
};
const discoveredActuators: Record<string, string> = {
  'irrigation.pump': 'pump-01',
  'lighting.light': 'light-01',
};

@Injectable()
export class IngestionService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly presence = new Map<
    string,
    { uptimeSeconds: number; firmwareVersion: string; status: string }
  >();
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(MqttService) private readonly mqtt: MqttService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
    @Inject(IrrigationService) private readonly irrigation: IrrigationService,
    @Inject(AutomationService) private readonly automation: AutomationService,
    @Inject(LightingService) private readonly lighting: LightingService,
  ) {}
  onModuleInit(): void {
    this.mqtt.setHandler((topic, payload, retained) => this.handle(topic, payload, retained));
    this.mqtt.subscribe(topicSubscriptions);
    this.timer = setInterval(() => {
      void this.updatePresence().catch(() => this.logger.event('error', 'core', 'presence.failed'));
    }, 5000);
    this.timer.unref();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
  async handle(topic: string, payload: Buffer, retained = false): Promise<void> {
    const route = parseTopic(topic);
    if (!route || !['status', 'telemetry', 'events'].includes(route.kind)) return;
    const previous = this.queues.get(route.nodeKey) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(() => this.processMessage(topic, payload, retained));
    this.queues.set(route.nodeKey, current);
    try {
      await current;
    } finally {
      if (this.queues.get(route.nodeKey) === current) this.queues.delete(route.nodeKey);
    }
  }
  private async processMessage(topic: string, payload: Buffer, retained: boolean): Promise<void> {
    const route = parseTopic(topic);
    if (!route) return;
    try {
      if (payload.length > 65536)
        throw new DomainError('INVALID_SENSOR_PAYLOAD', 'MQTT message is too large.');
      const data: unknown = JSON.parse(payload.toString('utf8'));
      if (route.kind === 'status') {
        const status = statusSchema.parse(data);
        if (status.nodeId !== route.nodeKey)
          throw new DomainError(
            'INVALID_SENSOR_PAYLOAD',
            'Topic and payload node identity must match.',
          );
        if (retained && status.status !== 'OFFLINE') return;
        const previous = this.presence.get(route.nodeKey);
        const node = await this.db.$transaction(async (tx) => {
          const known = await tx.node.findUnique({ where: { nodeKey: route.nodeKey } });
          if (known) {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${known.id}))::text`;
            await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${known.id}::uuid FOR UPDATE`;
            const current = await tx.node.findUnique({ where: { id: known.id } });
            if (!current || current.archivedAt) return null;
          }
          const active = await tx.node.upsert({
            where: { nodeKey: route.nodeKey },
            create: {
              nodeKey: route.nodeKey,
              displayName: route.nodeKey,
              firmwareVersion: status.firmwareVersion,
              capabilities: status.capabilities,
              status: status.status,
              lastSeenAt: status.status === 'OFFLINE' ? null : new Date(),
            },
            update: {
              firmwareVersion: status.firmwareVersion,
              capabilities: status.capabilities,
              status: status.status,
              ...(status.status !== 'OFFLINE' ? { lastSeenAt: new Date() } : {}),
            },
          });
          const hardware = nodeHardwareSchema.safeParse(active.hardware);
          for (const capability of status.capabilities) {
            const deviceKey = discoveredActuators[capability];
            if (deviceKey)
              await tx.device.upsert({
                where: { nodeId_deviceKey: { nodeId: active.id, deviceKey } },
                create: {
                  nodeId: active.id,
                  deviceKey,
                  type: capability,
                  category: 'ACTUATOR',
                  name: capability,
                  enabled: false,
                  metadata:
                    capability === 'irrigation.pump' &&
                    hardware.success &&
                    hardware.data.pump.enabled
                      ? { calibrationMlPerSecond: hardware.data.pump.flowMlPerSecond }
                      : {},
                },
                update: {},
              });
          }
          // Lease renewal is serialized with archival so no post-removal
          // heartbeat can grant this identity a new actuator lease.
          if (status.status !== 'OFFLINE') this.mqtt.publishClock(route.nodeKey);
          return active;
        });
        if (!node) {
          this.metrics.received.inc({ kind: route.kind, result: 'ignored' });
          return;
        }
        if (
          !previous ||
          previous.status === 'OFFLINE' ||
          status.status === 'OFFLINE' ||
          status.uptimeSeconds < previous.uptimeSeconds ||
          status.firmwareVersion !== previous.firmwareVersion
        )
          await this.invalidateLight(node.id);
        this.presence.set(route.nodeKey, {
          uptimeSeconds: status.uptimeSeconds,
          firmwareVersion: status.firmwareVersion,
          status: status.status,
        });
        this.realtime.emit('node.status', node, { nodeId: node.id });
      } else if (route.kind === 'telemetry') {
        if (retained) return;
        const telemetry = telemetrySchema.parse(data);
        if (telemetry.nodeId !== route.nodeKey)
          throw new DomainError(
            'INVALID_SENSOR_PAYLOAD',
            'Topic and payload node identity must match.',
          );
        await this.telemetry(route.nodeKey, telemetry);
      } else {
        if (retained) return;
        const result = commandResultSchema.parse(data);
        await this.irrigation.handleResult(route.nodeKey, result);
        await this.lighting.handleResult(route.nodeKey, result);
      }
      this.metrics.received.inc({ kind: route.kind, result: 'accepted' });
    } catch (error) {
      this.metrics.received.inc({ kind: route.kind, result: 'rejected' });
      this.logger.event('warn', 'mqtt', 'payload.rejected', {
        nodeKey: route.nodeKey,
        kind: route.kind,
        code: error instanceof DomainError ? error.code : 'INVALID_SENSOR_PAYLOAD',
      });
    }
  }
  private async telemetry(nodeKey: string, telemetry: Telemetry): Promise<void> {
    const timestamp = new Date(telemetry.timestamp);
    const now = new Date();
    if (
      timestamp.getTime() > now.getTime() + 5000 ||
      timestamp.getTime() < now.getTime() - 7 * 24 * 3600000
    )
      throw new DomainError(
        'INVALID_SENSOR_PAYLOAD',
        'Telemetry timestamp is outside the allowed window.',
      );
    const node = await this.db.node.findUnique({ where: { nodeKey } });
    if (!node)
      throw new DomainError('NODE_NOT_FOUND', 'Status discovery is required before telemetry.');
    if (node.archivedAt) return;
    if (node.status === 'OFFLINE' || node.status === 'UNKNOWN') await this.invalidateLight(node.id);
    let inserted = 0;
    const acceptedReadings: Telemetry['readings'] = [];
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${node.id}))::text`;
      await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${node.id}::uuid FOR UPDATE`;
      const current = await tx.node.findUnique({ where: { id: node.id } });
      if (!current || current.archivedAt) return;
      const rows: Prisma.SensorReadingCreateManyInput[] = [];
      for (const reading of telemetry.readings) {
        const type = sensorTypes[reading.measurement] ?? reading.measurement;
        const existing = await tx.device.findUnique({
          where: { nodeId_deviceKey: { nodeId: node.id, deviceKey: reading.deviceId } },
        });
        if (existing && (existing.category !== 'SENSOR' || existing.type !== type))
          throw new DomainError(
            'INVALID_SENSOR_PAYLOAD',
            'Telemetry references a device of a different type.',
          );
        const device =
          existing ??
          (await tx.device.create({
            data: {
              nodeId: node.id,
              deviceKey: reading.deviceId,
              type,
              category: 'SENSOR',
              name: reading.deviceId,
            },
          }));
        if (!device.enabled) continue;
        acceptedReadings.push(reading);
        rows.push({
          nodeId: node.id,
          deviceId: device.id,
          timestamp,
          measurement: reading.measurement,
          value: reading.value,
          unit: reading.unit,
        });
      }
      if (rows.length)
        inserted = (await tx.sensorReading.createMany({ data: rows, skipDuplicates: true })).count;
      if (now.getTime() - timestamp.getTime() <= this.config.value.sensorFreshnessSeconds * 1000) {
        await tx.node.update({
          where: { id: node.id },
          data: { lastSeenAt: now, status: node.status === 'DEGRADED' ? 'DEGRADED' : 'ONLINE' },
        });
      }
    });
    if (!inserted) return; // QoS replay does not re-trigger automation.
    this.metrics.readings.inc(inserted);
    const accepted = { ...telemetry, readings: acceptedReadings };
    this.realtime.emit('telemetry', accepted, { nodeId: node.id });
    if (timestamp.getTime() <= now.getTime()) await this.automation.evaluate(node.id, accepted);
  }
  async updatePresence(): Promise<void> {
    const stale = new Date(Date.now() - this.config.value.nodeOfflineSeconds * 1000);
    const nodes = await this.db.node.findMany({
      where: {
        archivedAt: null,
        status: { in: ['ONLINE', 'DEGRADED'] },
        lastSeenAt: { lt: stale },
      },
      take: 200,
    });
    for (const node of nodes) {
      const change = await this.db.node.updateMany({
        where: { id: node.id, archivedAt: null, lastSeenAt: { lt: stale } },
        data: { status: 'OFFLINE' },
      });
      if (change.count) {
        await this.invalidateLight(node.id);
        const presence = this.presence.get(node.nodeKey);
        if (presence) presence.status = 'OFFLINE';
        this.realtime.emit('node.status', { ...node, status: 'OFFLINE' }, { nodeId: node.id });
      }
    }
    this.metrics.online.set(
      await this.db.node.count({
        where: { archivedAt: null, status: 'ONLINE', lastSeenAt: { gte: stale } },
      }),
    );
  }
  private async invalidateLight(nodeId: string): Promise<void> {
    await this.db.lightState.updateMany({
      where: { nodeId },
      data: { confirmedAt: null, commandId: null, updatedAt: new Date(0) },
    });
  }
}

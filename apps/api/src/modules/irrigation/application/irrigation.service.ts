import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CommandResult, irrigationRequestSchema } from '@growboss/contracts';
import { resolvePlantProfile } from '../../../infrastructure/plant-profiles';
import { IrrigationSource, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { ConfigService } from '../../../infrastructure/config.service';
import { MqttService } from '../../../infrastructure/mqtt.service';
import { MetricsService } from '../../../infrastructure/metrics.service';
import { RealtimeService } from '../../../infrastructure/realtime.service';
import { StructuredLogger } from '../../../common/logging';
import { assertIrrigationSafe, DomainError, irrigationWindowStart } from '../domain/safety';

@Injectable()
export class IrrigationService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(MqttService) private readonly mqtt: MqttService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}
  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.expireCommands().catch(() =>
        this.logger.event('error', 'irrigation', 'timeout_scan.failed'),
      );
    }, 5000);
    this.timer.unref();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
  async irrigate(
    plantId: string,
    input: unknown,
    source: IrrigationSource = 'MANUAL',
    ruleId?: string,
  ) {
    const { amountMl } = irrigationRequestSchema.parse(input);
    if (!this.mqtt.connected)
      throw new DomainError('MQTT_PUBLISH_FAILED', 'The MQTT broker is unavailable.', 503);
    const lookup = await this.db.plant.findUnique({ where: { id: plantId } });
    if (!lookup || lookup.archivedAt)
      throw new DomainError('PLANT_NOT_FOUND', 'The plant was not found.', 404);
    if (!lookup.nodeId)
      throw new DomainError('NODE_NOT_ASSIGNED', 'Assign a node to this plant before irrigation.');
    const nodeId = lookup.nodeId;
    const now = new Date();
    const config = this.config.value;
    const reservation = await this.db.$transaction(
      async (tx) => {
        // Serializes safety checks and reservations across all API processes.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${nodeId}))::text`;
        const plant = await tx.plant.findUnique({
          where: { id: plantId },
          include: { node: { include: { devices: true } } },
        });
        if (!plant || plant.archivedAt || plant.nodeId !== nodeId || !plant.node)
          throw new DomainError('NODE_NOT_ASSIGNED', 'The assigned node changed. Please retry.');
        const profile = await resolvePlantProfile(tx, plant.profileKey);
        const node = plant.node;
        const pump =
          node.devices.find(
            (device) => device.type === 'irrigation.pump' && device.category === 'ACTUATOR',
          ) ?? null;
        const tank = await tx.sensorReading.findFirst({
          where: {
            nodeId,
            measurement: 'water_level',
            device: { enabled: true, category: 'SENSOR' },
          },
          orderBy: { timestamp: 'desc' },
        });
        const recent = await tx.irrigationEvent.findMany({
          where: { nodeId, startedAt: { gte: irrigationWindowStart(now) } },
          orderBy: { startedAt: 'desc' },
        });
        // Failed/time-out deliveries may have reached a node. Their reservation remains charged.
        const usedTodayMl = recent.reduce(
          (sum, event) => sum + Math.max(event.requestedMl, event.actualMl ?? 0),
          0,
        );
        assertIrrigationSafe({
          now,
          amountMl,
          nodeStatus: node.status,
          lastSeenAt: node.lastSeenAt,
          onlineTtlSeconds: config.nodeOfflineSeconds,
          capabilities: node.capabilities,
          pump,
          tank,
          tankFreshnessSeconds: config.sensorFreshnessSeconds,
          tankMinimumPercent: config.tankEmptyThresholdPercent,
          ...profile.irrigation.limits,
          minimumIntervalSeconds: profile.irrigation.limits.minimumIntervalMinutes * 60,
          usedTodayMl,
          lastIrrigationAt: recent[0]?.startedAt ?? null,
          pending: recent.some((event) => event.status === 'PENDING' || event.status === 'SENT'),
        });
        if (ruleId) {
          const rule = await tx.automationRule.findUnique({ where: { id: ruleId } });
          if (!rule || !rule.enabled || rule.plantId !== plantId)
            throw new DomainError('RULE_DISABLED', 'The automation rule is unavailable.');
          if (
            rule.lastTriggeredAt &&
            now.getTime() - rule.lastTriggeredAt.getTime() < rule.cooldownSeconds * 1000
          )
            throw new DomainError('COOLDOWN_ACTIVE', 'The automation cooldown is active.');
          await tx.automationRule.update({ where: { id: ruleId }, data: { lastTriggeredAt: now } });
          await tx.auditEvent.create({
            data: { module: 'irrigation', event: 'rule.triggered', plantId, nodeId, ruleId },
          });
        }
        const calibration =
          pump?.metadata && typeof pump.metadata === 'object' && !Array.isArray(pump.metadata)
            ? pump.metadata.calibrationMlPerSecond
            : undefined;
        const maxDurationSeconds =
          typeof calibration === 'number' && calibration > 0
            ? Math.ceil((amountMl / calibration) * 1.2)
            : config.maxPumpDurationSeconds;
        if (maxDurationSeconds > config.maxPumpDurationSeconds)
          throw new DomainError(
            'IRRIGATION_LIMIT_EXCEEDED',
            'The calibrated pump needs more time than the safe runtime limit.',
          );
        const commandId = randomUUID();
        const event = await tx.irrigationEvent.create({
          data: {
            plantId,
            nodeId,
            commandId,
            requestedMl: amountMl,
            source,
            maxDurationSeconds,
            expiresAt: new Date(now.getTime() + config.commandTimeoutSeconds * 1000),
            ruleId,
          },
        });
        await tx.auditEvent.create({
          data: {
            module: 'irrigation',
            event: 'action.planned',
            plantId,
            nodeId,
            commandId,
            ruleId,
            details: { amountMl, maxDurationSeconds },
          },
        });
        return { event, nodeKey: node.nodeKey };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 10000,
        timeout: 10000,
      },
    );
    const { event, nodeKey } = reservation;
    // Mark send before publish: a fast node may answer before the PUBACK callback.
    await this.db.irrigationEvent.updateMany({
      where: { id: event.id, status: 'PENDING' },
      data: { status: 'SENT', sentAt: new Date() },
    });
    try {
      await this.mqtt.publishCommand(nodeKey, {
        commandId: event.commandId,
        type: 'irrigation.dispense',
        payload: { amountMl, maxDurationSeconds: event.maxDurationSeconds },
      });
      await this.db.auditEvent.create({
        data: {
          module: 'irrigation',
          event: 'command.sent',
          plantId,
          nodeId,
          commandId: event.commandId,
          ruleId,
        },
      });
      this.metrics.irrigation.inc({ source });
      this.logger.event('info', 'irrigation', 'command.sent', {
        plantId,
        nodeId,
        commandId: event.commandId,
      });
    } catch (error) {
      const updated = await this.db.irrigationEvent.updateMany({
        where: { id: event.id, status: { in: ['PENDING', 'SENT'] } },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: 'MQTT_PUBLISH_FAILED; delivery is uncertain, reservation retained.',
        },
      });
      if (updated.count) {
        this.metrics.failures.inc({ reason: 'publish_failed' });
        await this.db.auditEvent.create({
          data: {
            module: 'irrigation',
            event: 'action.failed',
            plantId,
            nodeId,
            commandId: event.commandId,
            details: { reason: 'MQTT_PUBLISH_FAILED' },
          },
        });
        this.realtime.emit('irrigation.failed', { id: event.id }, { nodeId, plantId });
        throw error;
      }
      // A result already confirmed the action despite a missing broker acknowledgement.
    }
    const current = await this.db.irrigationEvent.findUniqueOrThrow({ where: { id: event.id } });
    this.realtime.emit('irrigation.updated', current, { nodeId, plantId });
    return current;
  }
  async handleResult(nodeKey: string, result: CommandResult): Promise<void> {
    if (result.type !== 'irrigation.dispense.completed') return;
    const event = await this.db.irrigationEvent.findUnique({
      where: { commandId: result.commandId },
      include: { node: true },
    });
    if (!event || event.node.nodeKey !== nodeKey || !['SENT', 'PENDING'].includes(event.status))
      return;
    if (
      result.payload.requestedMl !== undefined &&
      result.payload.requestedMl !== event.requestedMl
    )
      throw new DomainError(
        'INVALID_COMMAND_RESULT',
        'The command result amount does not match the request.',
      );
    const overDelivered = result.success && (result.payload.actualMl ?? 0) > event.requestedMl;
    const success = result.success && !overDelivered;
    const updated = await this.db.$transaction(async (tx) => {
      const change = await tx.irrigationEvent.updateMany({
        where: {
          id: event.id,
          status: { in: ['PENDING', 'SENT'] },
          expiresAt: { gte: new Date() },
        },
        data: {
          status: success ? 'COMPLETED' : 'FAILED',
          actualMl: result.payload.actualMl,
          completedAt: new Date(),
          errorMessage: success
            ? null
            : overDelivered
              ? 'The node reported more water than requested.'
              : (result.payload.errorMessage ?? 'The node rejected the irrigation command.'),
        },
      });
      if (change.count)
        await tx.auditEvent.create({
          data: {
            module: 'irrigation',
            event: success ? 'action.confirmed' : 'action.failed',
            plantId: event.plantId,
            nodeId: event.nodeId,
            commandId: result.commandId,
            ruleId: event.ruleId,
            details: { success, actualMl: result.payload.actualMl ?? null },
          },
        });
      return change.count;
    });
    if (updated) {
      if (!success) this.metrics.failures.inc({ reason: 'node_rejected' });
      this.realtime.emit(
        'irrigation.updated',
        await this.db.irrigationEvent.findUnique({ where: { id: event.id } }),
        { nodeId: event.nodeId, plantId: event.plantId },
      );
    }
  }
  async expireCommands(): Promise<void> {
    const events = await this.db.irrigationEvent.findMany({
      where: { status: { in: ['PENDING', 'SENT'] }, expiresAt: { lt: new Date() } },
      take: 100,
    });
    for (const event of events) {
      const changed = await this.db.$transaction(async (tx) => {
        const change = await tx.irrigationEvent.updateMany({
          where: { id: event.id, status: { in: ['PENDING', 'SENT'] } },
          data: {
            status: 'TIMED_OUT',
            completedAt: new Date(),
            errorMessage: 'The node did not confirm the command before its deadline.',
          },
        });
        if (change.count)
          await tx.auditEvent.create({
            data: {
              module: 'irrigation',
              event: 'action.failed',
              plantId: event.plantId,
              nodeId: event.nodeId,
              commandId: event.commandId,
              details: { reason: 'COMMAND_TIMEOUT' },
            },
          });
        return change.count;
      });
      if (changed) {
        this.metrics.failures.inc({ reason: 'timeout' });
        this.realtime.emit(
          'irrigation.updated',
          { ...event, status: 'TIMED_OUT' },
          { nodeId: event.nodeId, plantId: event.plantId },
        );
      }
    }
  }
}

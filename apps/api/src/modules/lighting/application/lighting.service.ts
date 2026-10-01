import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CommandResult, lightScheduleSchema } from '@growboss/contracts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { ConfigService } from '../../../infrastructure/config.service';
import { MqttService } from '../../../infrastructure/mqtt.service';
import { RealtimeService } from '../../../infrastructure/realtime.service';
import { StructuredLogger } from '../../../common/logging';
import { DomainError, isNodeOnline } from '../../irrigation/domain/safety';
import { scheduleIsOn } from '../domain/photoperiod';

@Injectable()
export class LightingService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private ticking = false;
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(MqttService) private readonly mqtt: MqttService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}
  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tick().catch(() => this.logger.event('error', 'lighting', 'schedule.failed'));
    }, 10000);
    this.timer.unref();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
  private async plant(plantId: string) {
    const plant = await this.db.plant.findUnique({
      where: { id: plantId },
      include: { node: { include: { devices: true, lightState: true } } },
    });
    if (!plant || plant.archivedAt)
      throw new DomainError('PLANT_NOT_FOUND', 'The plant was not found.', 404);
    return plant;
  }
  async getSchedule(plantId: string) {
    await this.plant(plantId);
    return this.db.lightSchedule.findUnique({ where: { plantId } });
  }
  async saveSchedule(plantId: string, input: unknown) {
    await this.plant(plantId);
    const data = lightScheduleSchema.parse(input);
    const schedule = await this.db.lightSchedule.upsert({
      where: { plantId },
      create: { ...data, plantId },
      update: data,
    });
    this.realtime.emit('light.schedule.updated', schedule, { plantId });
    await this.tick();
    return schedule;
  }
  async setLight(plantId: string, input: unknown) {
    const value = z
      .object({ on: z.boolean(), brightnessPercent: z.number().int().min(0).max(100) })
      .strict()
      .parse(input);
    return this.dispatch(plantId, value.on, value.brightnessPercent, true);
  }
  private async dispatch(plantId: string, on: boolean, brightnessPercent: number, manual = false) {
    const plant = await this.plant(plantId);
    const node = plant.node;
    if (
      !node ||
      !isNodeOnline(node.status, node.lastSeenAt, new Date(), this.config.value.nodeOfflineSeconds)
    )
      throw new DomainError('NODE_OFFLINE', 'The assigned node is currently offline.');
    const light = node.devices.find(
      (device) => device.type === 'lighting.light' && device.category === 'ACTUATOR',
    );
    if (!node.capabilities.includes('lighting.light') || !light)
      throw new DomainError('DEVICE_NOT_FOUND', 'A light actuator is required.');
    if (!light.enabled) throw new DomainError('DEVICE_DISABLED', 'The light actuator is disabled.');
    const state = node.lightState;
    const brightness = on ? brightnessPercent : 0;
    if (
      !manual &&
      state &&
      state.on === on &&
      state.brightnessPercent === brightness &&
      (state.confirmedAt ||
        Date.now() - state.updatedAt.getTime() < this.config.value.commandTimeoutSeconds * 1000)
    )
      return state;
    if (!this.mqtt.connected)
      throw new DomainError('MQTT_PUBLISH_FAILED', 'The MQTT broker is unavailable.', 503);
    const commandId = randomUUID();
    await this.db.lightState.upsert({
      where: { nodeId: node.id },
      create: { nodeId: node.id, on, brightnessPercent: brightness, commandId },
      update: { on, brightnessPercent: brightness, commandId, confirmedAt: null },
    });
    await this.mqtt.publishCommand(node.nodeKey, {
      commandId,
      type: 'lighting.set',
      payload: { on, brightnessPercent: brightness },
    });
    await this.db.auditEvent.create({
      data: {
        module: 'lighting',
        event: 'command.sent',
        plantId,
        nodeId: node.id,
        commandId,
        details: { on, brightnessPercent: brightness, source: manual ? 'MANUAL' : 'SCHEDULE' },
      },
    });
    const current = await this.db.lightState.findUnique({ where: { nodeId: node.id } });
    this.realtime.emit('light.updated', current, { nodeId: node.id, plantId });
    return current;
  }
  async handleResult(nodeKey: string, result: CommandResult): Promise<void> {
    if (result.type !== 'lighting.set.completed') return;
    const node = await this.db.node.findUnique({
      where: { nodeKey },
      include: { lightState: true, plant: true },
    });
    if (
      !node?.lightState ||
      node.lightState.commandId !== result.commandId ||
      node.lightState.confirmedAt ||
      Date.now() - node.lightState.updatedAt.getTime() >
        this.config.value.commandTimeoutSeconds * 1000
    )
      return;
    const state = node.lightState;
    if (
      result.success &&
      (state.on !== result.payload.on ||
        state.brightnessPercent !== result.payload.brightnessPercent)
    )
      throw new DomainError(
        'INVALID_COMMAND_RESULT',
        'The light confirmation differs from the requested state.',
      );
    const changed = await this.db.lightState.updateMany({
      where: { nodeId: node.id, commandId: result.commandId, confirmedAt: null },
      data: result.success ? { confirmedAt: new Date() } : { commandId: null },
    });
    if (!changed.count) return;
    await this.db.auditEvent.create({
      data: {
        module: 'lighting',
        event: result.success ? 'action.confirmed' : 'action.failed',
        plantId: node.plant?.id,
        nodeId: node.id,
        commandId: result.commandId,
        details: { success: result.success },
      },
    });
    this.realtime.emit(
      'light.updated',
      await this.db.lightState.findUnique({ where: { nodeId: node.id } }),
      { nodeId: node.id, plantId: node.plant?.id },
    );
  }
  async tick(): Promise<void> {
    if (this.ticking || !this.mqtt.connected) return;
    this.ticking = true;
    try {
      const schedules = await this.db.lightSchedule.findMany({
        where: { enabled: true, plant: { archivedAt: null } },
        take: 200,
      });
      for (const schedule of schedules) {
        try {
          await this.dispatch(
            schedule.plantId,
            scheduleIsOn(new Date(), schedule.startTime, schedule.endTime, schedule.timezone),
            schedule.brightnessPercent,
          );
        } catch (error) {
          this.logger.event('warn', 'lighting', 'schedule.blocked', {
            plantId: schedule.plantId,
            code: error instanceof DomainError ? error.code : 'LIGHT_FAILED',
          });
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}

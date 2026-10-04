import { Inject, Injectable } from '@nestjs/common';
import {
  CreatePlant,
  createPlantSchema,
  updatePlantSchema,
  measurementSchema,
  createProfileSchema,
  updateProfileSchema,
} from '@growboss/contracts';
import { plantProfiles } from '@growboss/config';
import {
  resolvePlantProfile,
  listPlantProfiles,
  lockAssignableProfile,
} from '../../../infrastructure/plant-profiles';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { ConfigService } from '../../../infrastructure/config.service';
import { RealtimeService } from '../../../infrastructure/realtime.service';
import { DomainError, isNodeOnline } from '../../irrigation/domain/safety';

const readingsQuery = z
  .object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    measurement: measurementSchema.optional(),
    limit: z.coerce.number().int().min(1).max(2000).default(500),
  })
  .strict()
  .refine((q) => !q.from || !q.to || new Date(q.from) <= new Date(q.to), 'from must precede to');

@Injectable()
export class CoreService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}
  private projectNode<T extends { status: string; lastSeenAt: Date | null }>(node: T): T {
    const online = isNodeOnline(
      node.status,
      node.lastSeenAt,
      new Date(),
      this.config.value.nodeOfflineSeconds,
    );
    return {
      ...node,
      status: online
        ? 'ONLINE'
        : node.status === 'DEGRADED'
          ? 'DEGRADED'
          : node.lastSeenAt
            ? 'OFFLINE'
            : 'UNKNOWN',
    };
  }
  async listPlants() {
    const plants = await this.db.plant.findMany({
      where: { archivedAt: null },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return Promise.all(plants.map((plant) => this.getPlant(plant.id)));
  }
  async getPlant(id: string) {
    const plant = await this.db.plant.findUnique({
      where: { id },
      include: { node: { include: { devices: true, lightState: true } } },
    });
    if (!plant || plant.archivedAt)
      throw new DomainError('PLANT_NOT_FOUND', 'The plant was not found.', 404);
    const [latestReadings, lastIrrigation] = await Promise.all([
      plant.nodeId
        ? this.db.sensorReading.findMany({
            where: { nodeId: plant.nodeId, device: { enabled: true } },
            orderBy: { timestamp: 'desc' },
            distinct: ['measurement'],
            take: 6,
          })
        : [],
      this.db.irrigationEvent.findFirst({ where: { plantId: id }, orderBy: { startedAt: 'desc' } }),
    ]);
    return {
      ...plant,
      node: plant.node ? this.projectNode(plant.node) : null,
      latestReadings,
      lastIrrigation,
      lightState: plant.node?.lightState ?? null,
    };
  }
  async createPlant(input: unknown) {
    const value: CreatePlant = createPlantSchema.parse(input);
    await resolvePlantProfile(this.db, value.profileKey);
    const plant = await this.db.$transaction(async (tx) => {
      await lockAssignableProfile(tx, value.profileKey);
      if (value.nodeId) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${value.nodeId}))::text`;
        await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${value.nodeId}::uuid FOR UPDATE`;
        const node = await tx.node.findUnique({ where: { id: value.nodeId } });
        if (!node || node.archivedAt)
          throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
      }
      return tx.plant.create({ data: value });
    });
    this.realtime.emit('plant.created', plant, { plantId: plant.id });
    return this.getPlant(plant.id);
  }
  async updatePlant(id: string, input: unknown) {
    const value = updatePlantSchema.parse(input);
    if (value.profileKey) await resolvePlantProfile(this.db, value.profileKey);
    if (value.nodeId && !(await this.db.node.findUnique({ where: { id: value.nodeId } })))
      throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
    await this.db.$transaction(async (tx) => {
      if (value.profileKey) await lockAssignableProfile(tx, value.profileKey);
      const existing = await tx.plant.findUnique({ where: { id } });
      if (!existing || existing.archivedAt)
        throw new DomainError('PLANT_NOT_FOUND', 'The plant was not found.', 404);
      const nodeIds = [
        ...new Set(
          [existing.nodeId, value.nodeId].filter(
            (nodeId): nodeId is string => typeof nodeId === 'string',
          ),
        ),
      ].sort();
      for (const nodeId of nodeIds) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${nodeId}))::text`;
        await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${nodeId}::uuid FOR UPDATE`;
        const node = await tx.node.findUnique({ where: { id: nodeId } });
        if (!node || node.archivedAt)
          throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
      }
      const current = await tx.plant.findUnique({ where: { id } });
      if (current?.nodeId !== existing.nodeId || current?.archivedAt)
        throw new DomainError('CONFLICT', 'The plant assignment changed. Please retry.');
      if (
        await tx.irrigationEvent.count({
          where: { plantId: id, status: { in: ['PENDING', 'SENT'] } },
        })
      )
        throw new DomainError(
          'COMMAND_PENDING',
          'Wait for the active irrigation before changing the plant.',
        );
      await tx.plant.update({ where: { id }, data: value });
    });
    const plant = await this.getPlant(id);
    this.realtime.emit('plant.updated', plant, { plantId: id });
    return plant;
  }
  async deletePlant(id: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const plant = await tx.plant.findUnique({ where: { id } });
      if (!plant || plant.archivedAt)
        throw new DomainError('PLANT_NOT_FOUND', 'The plant was not found.', 404);
      if (plant.nodeId)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${plant.nodeId}))::text`;
      const current = await tx.plant.findUnique({ where: { id } });
      if (current?.nodeId !== plant.nodeId || current?.archivedAt)
        throw new DomainError('CONFLICT', 'The plant assignment changed. Please retry.');
      if (
        await tx.irrigationEvent.count({
          where: { plantId: id, status: { in: ['PENDING', 'SENT'] } },
        })
      )
        throw new DomainError(
          'COMMAND_PENDING',
          'Wait for the active irrigation before deleting the plant.',
        );
      await tx.automationRule.updateMany({ where: { plantId: id }, data: { enabled: false } });
      await tx.lightSchedule.updateMany({ where: { plantId: id }, data: { enabled: false } });
      await tx.plant.update({ where: { id }, data: { nodeId: null, archivedAt: new Date() } });
      await tx.auditEvent.create({
        data: { module: 'core', event: 'plant.archived', plantId: id, nodeId: plant.nodeId },
      });
    });
    this.realtime.emit('plant.deleted', { id }, { plantId: id });
  }
  async listNodes() {
    return (
      await this.db.node.findMany({
        where: { archivedAt: null },
        include: {
          devices: true,
          plant: { where: { archivedAt: null }, select: { id: true, name: true } },
          lightState: true,
        },
        orderBy: { nodeKey: 'asc' },
        take: 200,
      })
    ).map((node) => this.projectNode(node));
  }
  async getNode(id: string) {
    const node = await this.db.node.findUnique({
      where: { id },
      include: { devices: true, plant: { where: { archivedAt: null } }, lightState: true },
    });
    if (!node || node.archivedAt)
      throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
    return this.projectNode(node);
  }
  async readings(id: string, input: unknown) {
    const query = readingsQuery.parse(input);
    const plant = await this.getPlant(id);
    if (!plant.nodeId) return [];
    const where: Prisma.SensorReadingWhereInput = {
      nodeId: plant.nodeId,
      ...(query.measurement ? { measurement: query.measurement } : {}),
      timestamp: {
        gte: query.from ? new Date(query.from) : new Date(Date.now() - 24 * 3600000),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      },
    };
    const readings = await this.db.sensorReading.findMany({
      where,
      orderBy: { timestamp: 'desc' },
      take: query.limit,
    });
    return readings.reverse();
  }
  async irrigationEvents(id: string) {
    await this.getPlant(id);
    return this.db.irrigationEvent.findMany({
      where: { plantId: id },
      orderBy: { startedAt: 'desc' },
      take: 100,
    });
  }
  async auditEvents(id: string) {
    await this.getPlant(id);
    return this.db.auditEvent.findMany({
      where: { plantId: id },
      orderBy: { timestamp: 'desc' },
      take: 100,
    });
  }
  async updateDevice(id: string, input: unknown) {
    const value = z
      .object({
        enabled: z.boolean().optional(),
        name: z.string().trim().min(1).max(120).optional(),
        calibrationMlPerSecond: z.number().positive().max(1000).optional(),
      })
      .strict()
      .parse(input);
    const device = await this.db.device.findUnique({ where: { id } });
    if (!device) throw new DomainError('DEVICE_NOT_FOUND', 'The device was not found.', 404);
    const metadata =
      typeof device.metadata === 'object' &&
      device.metadata !== null &&
      !Array.isArray(device.metadata)
        ? device.metadata
        : {};
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${device.nodeId}))::text`;
      const node = await tx.node.findUnique({ where: { id: device.nodeId } });
      if (!node || node.archivedAt)
        throw new DomainError('DEVICE_NOT_FOUND', 'The device was not found.', 404);
      if (
        await tx.irrigationEvent.count({
          where: { nodeId: device.nodeId, status: { in: ['PENDING', 'SENT'] } },
        })
      )
        throw new DomainError(
          'COMMAND_PENDING',
          'Wait for the active irrigation before changing devices.',
        );
      return tx.device.update({
        where: { id },
        data: {
          enabled: value.enabled,
          name: value.name,
          ...(value.calibrationMlPerSecond
            ? { metadata: { ...metadata, calibrationMlPerSecond: value.calibrationMlPerSecond } }
            : {}),
        },
      });
    });
  }
  async createProfile(input: unknown) {
    const value = createProfileSchema.parse(input);
    if (Object.hasOwn(plantProfiles, value.key))
      throw new DomainError('PROFILE_EXISTS', 'Dieser Profilschlüssel ist bereits vergeben.', 409);
    try {
      await this.db.plantProfile.create({
        data: { key: value.key, definition: value as Prisma.InputJsonObject },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new DomainError(
          'PROFILE_EXISTS',
          'Dieser Profilschlüssel ist bereits vergeben.',
          409,
        );
      throw error;
    }
    this.realtime.emit('profile.created', value);
    return value;
  }
  async updateProfile(inputKey: string, input: unknown) {
    const key = createProfileSchema.shape.key.parse(inputKey);
    const definition = updateProfileSchema.parse(input);
    const value = { key, ...definition };
    await this.db.$transaction(async (tx) => {
      const lock = `profile:${key}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))::text`;
      const stored = await tx.plantProfile.findUnique({ where: { key } });
      if (stored?.archivedAt || (!stored && !Object.hasOwn(plantProfiles, key)))
        throw new DomainError('PROFILE_NOT_FOUND', 'Das Pflanzenprofil wurde nicht gefunden.', 404);
      await tx.plantProfile.upsert({
        where: { key },
        create: { key, definition: value as Prisma.InputJsonObject },
        update: { definition: value as Prisma.InputJsonObject },
      });
    });
    this.realtime.emit('profile.updated', value);
    return value;
  }
  async deleteProfile(input: string): Promise<void> {
    const key = createProfileSchema.shape.key.parse(input);
    if (Object.hasOwn(plantProfiles, key))
      throw new DomainError(
        'PROFILE_PROTECTED',
        'Das Standardprofil kann nicht gelöscht werden.',
        409,
      );
    await this.db.$transaction(async (tx) => {
      const lock = `profile:${key}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))::text`;
      const profile = await tx.plantProfile.findUnique({ where: { key } });
      if (!profile)
        throw new DomainError('PROFILE_NOT_FOUND', 'Das Pflanzenprofil wurde nicht gefunden.', 404);
      if (profile.archivedAt) return;
      if (await tx.plant.count({ where: { profileKey: key, archivedAt: null } }))
        throw new DomainError(
          'PROFILE_IN_USE',
          'Das Profil wird noch von einer Pflanze verwendet. Bitte zuerst ein anderes Profil zuweisen.',
          409,
        );
      await tx.plantProfile.update({ where: { key }, data: { archivedAt: new Date() } });
    });
    this.realtime.emit('profile.deleted', { key });
  }
  async settings() {
    const config = this.config.value;
    return {
      system: {
        version: '0.1.0',
        environment: config.nodeEnv,
        apiPort: config.apiPort,
        mqttConfigured: true,
        mqttHost: new URL(config.mqttUrl).hostname,
        timezone: 'Europe/Berlin',
        authentication: 'local-network-only',
      },
      safety: {
        nodeOfflineSeconds: config.nodeOfflineSeconds,
        sensorFreshnessSeconds: config.sensorFreshnessSeconds,
        maxPumpDurationSeconds: config.maxPumpDurationSeconds,
        commandTimeoutSeconds: config.commandTimeoutSeconds,
        tankEmptyThresholdPercent: config.tankEmptyThresholdPercent,
      },
      profiles: await listPlantProfiles(this.db),
    };
  }
}

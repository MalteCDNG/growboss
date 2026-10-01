import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { FirmwareBuild as FirmwareBuildRecord, Prisma } from '@prisma/client';
import {
  FirmwareBuild,
  hotspotConfigurationSchema,
  nodeProvisionRequestSchema,
  nodeUpdateSchema,
  mqttHostSchema,
} from '@growboss/contracts';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../infrastructure/prisma.service';
import { RealtimeService } from '../../infrastructure/realtime.service';
import { StructuredLogger } from '../../common/logging';
import { ConfigService } from '../../infrastructure/config.service';
import { CoreService } from '../core/application/core.service';
import { DomainError } from '../irrigation/domain/safety';
import { HostAgentService } from './host-agent.service';
import { FirmwareBuilderService, BuilderState } from './firmware-builder.service';
import { NodeCredentialsService, CredentialRevocation } from './node-credentials.service';

@Injectable()
export class ProvisioningService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private polling = false;
  private readonly maximumBuildAge = 1800 * 1000;
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CoreService) private readonly core: CoreService,
    @Inject(FirmwareBuilderService) private readonly builder: FirmwareBuilderService,
    @Inject(NodeCredentialsService) private readonly credentials: NodeCredentialsService,
    @Inject(HostAgentService) private readonly host: HostAgentService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}
  async onModuleInit(): Promise<void> {
    // Secrets are deliberately not persisted. A dispatch interrupted before
    // acknowledgement cannot be reconstructed or automatically resent.
    await this.db.firmwareBuild.updateMany({
      where: { status: 'QUEUED' },
      data: {
        status: 'FAILED',
        finishedAt: new Date(),
        errorMessage:
          'Der API-Neustart hat die Build-Anforderung unterbrochen. Bitte einen neuen Build anfordern.',
      },
    });
    this.timer = setInterval(
      () => void this.poll().catch(() => this.logger.event('warn', 'firmware', 'poll.failed')),
      5000,
    );
    this.timer.unref();
    await this.poll();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
  private mqttDefaults() {
    const rawPort = Number(process.env.NODE_MQTT_PORT ?? 1883);
    return {
      hostSuggestion: process.env.NODE_MQTT_HOST?.trim() || '',
      port: Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 1883,
    };
  }
  async setup() {
    const [builder, hotspot] = await Promise.all([
      this.builder.availability(),
      this.host.getStatus(),
    ]);
    return {
      boards: [
        { id: 'esp32', name: 'ESP32 DevKit / WROOM' },
        { id: 'esp32c3', name: 'ESP32-C3' },
        { id: 'esp32s3', name: 'ESP32-S3' },
      ],
      builder,
      hotspot,
      mqtt: this.mqttDefaults(),
    };
  }
  getHotspot() {
    return this.host.getStatus();
  }
  async configureHotspot(input: unknown) {
    const value = hotspotConfigurationSchema.parse(input);
    await this.host.configure(value);
    return this.host.getStatus();
  }
  async updateNode(id: string, input: unknown) {
    const value = nodeUpdateSchema.parse(input);
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))::text`;
      await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${id}::uuid FOR UPDATE`;
      const node = await tx.node.findUnique({ where: { id } });
      if (!node || node.archivedAt)
        throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
      await tx.node.update({ where: { id }, data: value });
    });
    const node = await this.core.getNode(id);
    this.realtime.emit('node.updated', node, { nodeId: id });
    return node;
  }
  async provision(input: unknown, nodeId?: string) {
    const value = nodeProvisionRequestSchema.parse(input);
    const kind = nodeId ? 'REBUILD' : 'PROVISION';
    const replay = await this.db.firmwareBuild.findUnique({
      where: { requestId: value.requestId },
    });
    if (replay) {
      this.assertReplay(replay, kind, nodeId);
      return { node: await this.core.getNode(replay.nodeId), build: this.project(replay) };
    }
    let existingPassword: string | undefined;
    if (nodeId) {
      const existing = await this.db.node.findUnique({ where: { id: nodeId } });
      if (!existing || existing.archivedAt)
        throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
      existingPassword = await this.credentials.read(existing.nodeKey);
    }
    if (!(await this.builder.availability()).available)
      throw new DomainError(
        'FIRMWARE_BUILDER_UNAVAILABLE',
        'The firmware builder is unavailable.',
        503,
      );
    const hotspot = value.network.mode === 'hotspot' ? await this.host.getCredentials() : null;
    const defaults = this.mqttDefaults();
    const mqttHost = hotspot?.address ?? value.network.mqttHost ?? defaults.hostSuggestion;
    if (!mqttHost)
      throw new DomainError(
        'MQTT_HOST_REQUIRED',
        'An MQTT hostname or IPv4 address reachable from the ESP32 is required.',
        400,
      );
    if (!mqttHostSchema.safeParse(mqttHost).success)
      throw new DomainError('INVALID_MQTT_HOST', 'The configured MQTT host is invalid.', 400);
    const wifi = hotspot
      ? { ssid: hotspot.ssid, password: hotspot.password }
      : { ssid: value.network.ssid!, password: value.network.password ?? '' };
    const reservation = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${value.requestId}))::text`;
      const prior = await tx.firmwareBuild.findUnique({ where: { requestId: value.requestId } });
      if (prior) {
        this.assertReplay(prior, kind, nodeId);
        return { build: prior, created: false };
      }
      if (nodeId) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${nodeId}))::text`;
        await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${nodeId}::uuid FOR UPDATE`;
        const node = await tx.node.findUnique({ where: { id: nodeId } });
        if (!node || node.archivedAt)
          throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
      }
      const node = nodeId
        ? await tx.node.update({
            where: { id: nodeId },
            data: {
              displayName: value.displayName,
              board: value.board,
              hardware: value.hardware as Prisma.InputJsonValue,
            },
          })
        : await tx.node.create({
            data: {
              nodeKey: `GB-${randomBytes(8).toString('hex').toUpperCase()}`,
              displayName: value.displayName,
              status: 'UNKNOWN',
              capabilities: [],
              board: value.board,
              hardware: value.hardware as Prisma.InputJsonValue,
            },
          });
      const build = await tx.firmwareBuild.create({
        data: {
          requestId: value.requestId,
          nodeId: node.id,
          board: value.board,
          requestKind: kind,
        },
      });
      await tx.auditEvent.create({
        data: {
          module: 'firmware',
          event: 'build.requested',
          nodeId: node.id,
          details: { buildId: build.id, board: value.board, kind },
        },
      });
      return { build, created: true };
    });
    if (reservation.created) {
      const node = await this.db.node.findUniqueOrThrow({
        where: { id: reservation.build.nodeId },
      });
      try {
        const password = existingPassword ?? (await this.credentials.create(node.nodeKey));
        const state = await this.builder.dispatch({
          id: reservation.build.id,
          board: value.board,
          nodeKey: node.nodeKey,
          displayName: value.displayName,
          hardware: value.hardware,
          wifi,
          mqtt: {
            host: mqttHost,
            port: hotspot ? defaults.port : (value.network.mqttPort ?? defaults.port),
            username: node.nodeKey,
            password,
          },
        });
        await this.applyState(reservation.build.id, state);
      } catch {
        await this.fail(
          reservation.build.id,
          'Der Firmware-Build konnte nicht gestartet werden. Bitte mit einer neuen requestId erneut versuchen.',
        );
      }
      this.realtime.emit('node.updated', await this.core.getNode(node.id), { nodeId: node.id });
    }
    const build = await this.db.firmwareBuild.findUniqueOrThrow({
      where: { id: reservation.build.id },
    });
    return { node: await this.core.getNode(build.nodeId), build: this.project(build) };
  }
  private assertReplay(build: FirmwareBuildRecord, kind: string, nodeId?: string) {
    if (build.requestKind !== kind || (nodeId && build.nodeId !== nodeId))
      throw new DomainError(
        'REQUEST_ID_CONFLICT',
        'This requestId belongs to a different provisioning request.',
        409,
      );
  }
  private project(build: FirmwareBuildRecord): FirmwareBuild {
    return {
      id: build.id,
      nodeId: build.nodeId,
      board: build.board as FirmwareBuild['board'],
      status: build.status,
      createdAt: build.createdAt.toISOString(),
      finishedAt: build.finishedAt?.toISOString() ?? null,
      errorMessage: build.errorMessage,
      downloadUrl: build.status === 'READY' ? `/firmware-builds/${build.id}/download` : null,
    };
  }
  async getBuild(id: string): Promise<FirmwareBuild> {
    const build = await this.db.firmwareBuild.findUnique({ where: { id } });
    if (!build)
      throw new DomainError('FIRMWARE_BUILD_NOT_FOUND', 'The firmware build was not found.', 404);
    const node = await this.db.node.findUnique({ where: { id: build.nodeId } });
    if (!node || node.archivedAt)
      throw new DomainError('FIRMWARE_BUILD_NOT_FOUND', 'The firmware build was not found.', 404);
    if (build.status === 'BUILDING') await this.refresh(build);
    return this.project(await this.db.firmwareBuild.findUniqueOrThrow({ where: { id } }));
  }
  async download(id: string): Promise<Buffer> {
    const build = await this.getBuild(id);
    if (build.status !== 'READY')
      throw new DomainError('FIRMWARE_BUILD_NOT_READY', 'The firmware archive is not ready.', 409);
    return this.builder.download(id);
  }
  async deleteNode(id: string): Promise<void> {
    let revocation: CredentialRevocation | null = null;
    try {
      await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))::text`;
        await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${id}::uuid FOR UPDATE`;
        const node = await tx.node.findUnique({ where: { id } });
        if (!node) throw new DomainError('NODE_NOT_FOUND', 'The node was not found.', 404);
        if (
          !(await tx.firmwareBuild.findFirst({ where: { nodeId: id, requestKind: 'PROVISION' } }))
        )
          throw new DomainError(
            'NODE_NOT_MANAGED',
            'Only nodes provisioned by this installation can be removed safely.',
            409,
          );
        if (!node.archivedAt) {
          if (await tx.plant.count({ where: { nodeId: id, archivedAt: null } }))
            throw new DomainError(
              'NODE_ASSIGNED',
              'Unassign this node from its plant before removing it.',
              409,
            );
          if (
            await tx.irrigationEvent.count({
              where: { nodeId: id, status: { in: ['PENDING', 'SENT'] } },
            })
          )
            throw new DomainError(
              'COMMAND_PENDING',
              'Wait for the active irrigation before removing the node.',
              409,
            );
          const light = await tx.lightState.findUnique({ where: { nodeId: id } });
          if (
            light?.commandId &&
            !light.confirmedAt &&
            Date.now() - light.updatedAt.getTime() <= this.config.value.commandTimeoutSeconds * 1000
          )
            throw new DomainError(
              'COMMAND_PENDING',
              'Wait for the active light command before removing the node.',
              409,
            );
          if (
            await tx.firmwareBuild.count({
              where: { nodeId: id, status: { in: ['QUEUED', 'BUILDING'] } },
            })
          )
            throw new DomainError(
              'FIRMWARE_BUILD_PENDING',
              'Wait for the active firmware build before removing the node.',
              409,
            );
        }
        revocation = await this.credentials.revoke(node.nodeKey);
        if (!node.archivedAt) {
          await tx.node.update({
            where: { id },
            data: { archivedAt: new Date(), status: 'OFFLINE' },
          });
          await tx.auditEvent.create({
            data: { module: 'core', event: 'node.archived', nodeId: id },
          });
        }
      });
    } catch (error) {
      const lease = revocation as CredentialRevocation | null;
      if (lease) {
        try {
          await lease.rollback();
        } catch {
          throw new DomainError(
            'NODE_CREDENTIALS_UNAVAILABLE',
            'Node credential rollback failed. Retry removing this node.',
            503,
          );
        }
      }
      throw error;
    }
    const lease = revocation as CredentialRevocation | null;
    if (lease)
      await lease
        .commit()
        .catch(() =>
          this.logger.event('warn', 'core', 'revoked_credentials.cleanup_failed', { nodeId: id }),
        );
    this.realtime.emit('node.deleted', { id }, { nodeId: id });
    await this.cleanupNodeBuilds(id);
  }
  private async cleanupNodeBuilds(nodeId: string): Promise<void> {
    try {
      const builds = await this.db.firmwareBuild.findMany({
        where: { nodeId },
        select: { id: true },
        take: 100,
      });
      await Promise.all(
        builds.map(async (build) => {
          try {
            await this.builder.remove(build.id);
          } catch {
            this.logger.event('warn', 'firmware', 'archive.cleanup_failed', {
              nodeId,
              buildId: build.id,
            });
          }
        }),
      );
    } catch {
      this.logger.event('warn', 'firmware', 'archive.cleanup_failed', { nodeId });
    }
  }
  private async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const builds = await this.db.firmwareBuild.findMany({
        where: { status: 'BUILDING' },
        orderBy: { createdAt: 'asc' },
        take: 50,
      });
      await Promise.all(builds.map((build) => this.refresh(build)));
    } finally {
      this.polling = false;
    }
  }
  private async refresh(build: FirmwareBuildRecord) {
    try {
      await this.applyState(build.id, await this.builder.status(build.id));
    } catch (error) {
      if (error instanceof DomainError && error.code === 'FIRMWARE_BUILD_LOST')
        await this.fail(
          build.id,
          'Der Builder hat diesen Auftrag nicht mehr. Bitte einen neuen Firmware-Build anfordern.',
        );
      else if (Date.now() - build.createdAt.getTime() > this.maximumBuildAge)
        await this.fail(
          build.id,
          'Der Firmware-Build wurde innerhalb von 30 Minuten nicht abgeschlossen. Bitte einen neuen Build anfordern.',
        );
    }
    // A responsive but permanently queued builder must also reach a terminal state.
    if (Date.now() - build.createdAt.getTime() > this.maximumBuildAge)
      await this.fail(
        build.id,
        'Der Firmware-Build wurde innerhalb von 30 Minuten nicht abgeschlossen. Bitte einen neuen Build anfordern.',
      );
  }
  private async applyState(id: string, state: BuilderState) {
    const status = state.status === 'QUEUED' ? 'BUILDING' : state.status;
    const change = await this.db.firmwareBuild.updateMany({
      where: { id, status: { in: ['QUEUED', 'BUILDING'] } },
      data: {
        status,
        ...(status === 'READY' || status === 'FAILED' ? { finishedAt: new Date() } : {}),
        errorMessage:
          status === 'FAILED'
            ? 'Der Firmware-Builder konnte das Projekt nicht erstellen. Bitte Konfiguration prüfen und einen neuen Build anfordern.'
            : null,
      },
    });
    if (change.count)
      this.realtime.emit(
        'firmware.updated',
        this.project(await this.db.firmwareBuild.findUniqueOrThrow({ where: { id } })),
      );
  }
  private async fail(id: string, message: string) {
    const change = await this.db.firmwareBuild.updateMany({
      where: { id, status: { in: ['QUEUED', 'BUILDING'] } },
      data: { status: 'FAILED', finishedAt: new Date(), errorMessage: message },
    });
    if (change.count)
      this.realtime.emit(
        'firmware.updated',
        this.project(await this.db.firmwareBuild.findUniqueOrThrow({ where: { id } })),
      );
  }
}

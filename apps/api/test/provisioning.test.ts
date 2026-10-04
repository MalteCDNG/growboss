import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FirmwareBuild, Node } from '@prisma/client';
import { defaultNodeHardware } from '@growboss/contracts';
import { ProvisioningService } from '../src/modules/provisioning/provisioning.service';
import { FirmwareBuilderService } from '../src/modules/provisioning/firmware-builder.service';
import { NodeCredentialsService } from '../src/modules/provisioning/node-credentials.service';
import { HostAgentService } from '../src/modules/provisioning/host-agent.service';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { CoreService } from '../src/modules/core/application/core.service';
import { RealtimeService } from '../src/infrastructure/realtime.service';
import { StructuredLogger } from '../src/common/logging';
import { DomainError } from '../src/modules/irrigation/domain/safety';
import { ConfigService } from '../src/infrastructure/config.service';

function fixture() {
  const nodes = new Map<string, Node>();
  const builds = new Map<string, FirmwareBuild>();
  const audits: unknown[] = [];
  const db = {
    plantProfile: { findUnique: vi.fn().mockResolvedValue(null) },
    node: {
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => nodes.get(where.id) ?? null,
      ),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) =>
        nodes.get(where.id)!,
      ),
      create: vi.fn(async ({ data }: { data: Partial<Node> }) => {
        const node = {
          id: randomUUID(),
          firmwareVersion: null,
          lastSeenAt: null,
          status: 'UNKNOWN',
          capabilities: [],
          createdAt: new Date(),
          updatedAt: new Date(),
          board: null,
          hardware: null,
          archivedAt: null,
          ...data,
        } as Node;
        nodes.set(node.id, node);
        return node;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Node> }) => {
        const node = { ...nodes.get(where.id)!, ...data };
        nodes.set(node.id, node);
        return node;
      }),
    },
    firmwareBuild: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; requestId?: string } }) =>
        where.id
          ? (builds.get(where.id) ?? null)
          : ([...builds.values()].find((build) => build.requestId === where.requestId) ?? null),
      ),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) =>
        builds.get(where.id)!,
      ),
      findMany: vi.fn(async ({ where }: { where: { status?: string; nodeId?: string } }) =>
        [...builds.values()].filter(
          (build) =>
            (!where.status || build.status === where.status) &&
            (!where.nodeId || build.nodeId === where.nodeId),
        ),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { nodeId: string; requestKind: string } }) =>
          [...builds.values()].find(
            (build) => build.nodeId === where.nodeId && build.requestKind === where.requestKind,
          ) ?? null,
      ),
      count: vi.fn(
        async ({ where }: { where: { nodeId: string; status: { in: string[] } } }) =>
          [...builds.values()].filter(
            (build) => build.nodeId === where.nodeId && where.status.in.includes(build.status),
          ).length,
      ),
      create: vi.fn(async ({ data }: { data: Partial<FirmwareBuild> }) => {
        const build = {
          id: randomUUID(),
          status: 'QUEUED',
          createdAt: new Date(),
          finishedAt: null,
          errorMessage: null,
          ...data,
        } as FirmwareBuild;
        builds.set(build.id, build);
        return build;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id?: string; status: string | { in: string[] } };
          data: Partial<FirmwareBuild>;
        }) => {
          let count = 0;
          for (const build of builds.values()) {
            const matches =
              typeof where.status === 'string'
                ? where.status === build.status
                : where.status.in.includes(build.status);
            if ((!where.id || where.id === build.id) && matches) {
              builds.set(build.id, { ...build, ...data });
              count++;
            }
          }
          return { count };
        },
      ),
    },
    auditEvent: {
      create: vi.fn(async (input: unknown) => {
        audits.push(input);
      }),
    },
    plant: { count: vi.fn().mockResolvedValue(0), create: vi.fn() },
    irrigationEvent: { count: vi.fn().mockResolvedValue(0) },
    lightState: { findUnique: vi.fn().mockResolvedValue(null) },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  // Serialize transactions as PostgreSQL's requestId lock does. The checks
  // below exercise concurrent service calls and observable dispatch behavior.
  let transactionQueue = Promise.resolve();
  db.$transaction.mockImplementation(
    async (operation: (transaction: typeof db) => Promise<unknown>) => {
      const previous = transactionQueue;
      let release!: () => void;
      transactionQueue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      const savedNodes = new Map([...nodes].map(([id, node]) => [id, { ...node }]));
      const savedBuilds = new Map([...builds].map(([id, build]) => [id, { ...build }]));
      const savedAuditCount = audits.length;
      try {
        return await operation(db);
      } catch (error) {
        nodes.clear();
        for (const [id, node] of savedNodes) nodes.set(id, node);
        builds.clear();
        for (const [id, build] of savedBuilds) builds.set(id, build);
        audits.length = savedAuditCount;
        throw error;
      } finally {
        release();
      }
    },
  );
  const builder = {
    availability: vi.fn(async () => ({ available: true, message: null })),
    dispatch: vi.fn(async ({ id }: { id: string }) => ({ id, status: 'BUILDING' })),
    status: vi.fn(async (id: string) => ({ id, status: 'READY' })),
    download: vi.fn(async () => Buffer.from('private zip')),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  const revocation = {
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
  };
  const credentials = {
    create: vi.fn(async () => 'private-node-password'),
    read: vi.fn(async () => 'existing-private-password'),
    revoke: vi.fn().mockResolvedValue(revocation),
  };
  const hotspot = {
    available: false,
    active: false,
    ssid: null,
    address: null,
    message: 'Kein Pi',
  };
  const host = {
    getStatus: vi.fn(async () => hotspot),
    configure: vi.fn(async () => ({
      ssid: 'Growboss',
      password: 'private-hotspot-password',
      address: '10.42.0.1',
    })),
    getCredentials: vi.fn(async () => ({
      ssid: 'Growboss',
      password: 'private-hotspot-password',
      address: '10.42.0.1',
    })),
  };
  const core = {
    getNode: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node || node.archivedAt) throw new DomainError('NODE_NOT_FOUND', 'Not found', 404);
      return { ...node, devices: [], plant: null, lightState: null };
    }),
  };
  const realtime = { emit: vi.fn() };
  const service = new ProvisioningService(
    db as unknown as PrismaService,
    core as unknown as CoreService,
    builder as unknown as FirmwareBuilderService,
    credentials as unknown as NodeCredentialsService,
    host as unknown as HostAgentService,
    realtime as unknown as RealtimeService,
    { event: vi.fn() } as unknown as StructuredLogger,
    { value: { commandTimeoutSeconds: 60 } } as ConfigService,
  );
  const request = {
    requestId: randomUUID(),
    displayName: 'Gewächshaus',
    board: 'esp32',
    network: {
      mode: 'wifi',
      ssid: 'Garten',
      password: 'private-wifi-password',
      mqttHost: '192.168.1.10',
    },
    hardware: defaultNodeHardware('esp32', true),
  };
  return {
    service,
    db,
    nodes,
    builds,
    audits,
    builder,
    credentials,
    host,
    realtime,
    request,
    revocation,
  };
}

afterEach(() => vi.unstubAllEnvs());
describe('Node provisionieren und private Firmware-Builds verfolgen', () => {
  it('verlangt bei WLAN einen erreichbaren Brokerhost statt eines erfundenen Standardwerts', async () => {
    const f = fixture();
    vi.stubEnv('NODE_MQTT_HOST', '');
    expect((await f.service.setup()).mqtt.hostSuggestion).toBe('');
    await expect(
      f.service.provision({ ...f.request, network: { mode: 'wifi', ssid: 'Garten' } }),
    ).rejects.toMatchObject({ code: 'MQTT_HOST_REQUIRED', status: 400 });
    expect(f.nodes.size).toBe(0);
    expect(f.builder.dispatch).not.toHaveBeenCalled();
  });
  it('reserviert genau einen Node/Build bei parallel wiederholter requestId und legt keine Geheimnisse offen', async () => {
    const f = fixture();
    const [first, replay] = await Promise.all([
      f.service.provision(f.request),
      f.service.provision({ ...f.request, network: { ...f.request.network, password: '' } }),
    ]);
    expect(first.node.id).toBe(replay.node.id);
    expect(first.build.id).toBe(replay.build.id);
    expect(f.nodes.size).toBe(1);
    expect(f.builds.size).toBe(1);
    expect(f.builder.dispatch).toHaveBeenCalledOnce();
    expect(f.credentials.create).toHaveBeenCalledOnce();
    expect(first.node).toMatchObject({
      status: 'UNKNOWN',
      devices: [],
      displayName: 'Gewächshaus',
      board: 'esp32',
      hardware: f.request.hardware,
    });
    const publicAndStored = JSON.stringify({
      first,
      replay,
      audits: f.audits,
      nodes: [...f.nodes.values()],
      builds: [...f.builds.values()],
      events: f.realtime.emit.mock.calls,
    });
    expect(publicAndStored).not.toContain('private-wifi-password');
    expect(publicAndStored).not.toContain('private-node-password');
    expect(f.builder.dispatch.mock.calls[0]?.[0]).toMatchObject({
      wifi: { password: 'private-wifi-password' },
      mqtt: { password: 'private-node-password', username: first.node.nodeKey },
      hardware: f.request.hardware,
    });
  });
  it('behält MQTT-Zugangsdaten bei Regeneration und lehnt requestId für andere Nodes ab', async () => {
    const f = fixture();
    const first = await f.service.provision(f.request);
    const rebuild = await f.service.provision(
      { ...f.request, requestId: randomUUID(), displayName: 'Neuer Name' },
      first.node.id,
    );
    expect(rebuild.node.nodeKey).toBe(first.node.nodeKey);
    expect(rebuild.node.displayName).toBe('Neuer Name');
    expect(f.credentials.create).toHaveBeenCalledOnce();
    expect(f.credentials.read).toHaveBeenCalledWith(first.node.nodeKey);
    expect(f.builder.dispatch.mock.calls.at(-1)?.[0]).toMatchObject({
      mqtt: { password: 'existing-private-password' },
    });
    await expect(f.service.provision(f.request, randomUUID())).rejects.toMatchObject({
      code: 'REQUEST_ID_CONFLICT',
    });
  });
  it('verwendet private Hotspotdaten intern, aber gibt nur öffentlichen Status zurück', async () => {
    const f = fixture();
    await f.service.provision({ ...f.request, network: { mode: 'hotspot' } });
    expect(f.builder.dispatch.mock.calls[0]?.[0]).toMatchObject({
      wifi: { ssid: 'Growboss', password: 'private-hotspot-password' },
      mqtt: { host: '10.42.0.1' },
    });
    const state = await f.service.configureHotspot({
      ssid: 'Growboss',
      password: 'private-hotspot-password',
    });
    expect(state).not.toHaveProperty('password');
    expect(JSON.stringify(f.audits)).not.toContain('private-hotspot-password');
  });
  it('markiert ungewissen Dispatch als FAILED und sendet bei Replay nie automatisch erneut', async () => {
    const f = fixture();
    f.builder.dispatch.mockRejectedValue(new Error('private-wifi-password private-node-password'));
    const first = await f.service.provision(f.request);
    const replay = await f.service.provision(f.request);
    expect(first.build.status).toBe('FAILED');
    expect(first.build.finishedAt).toBeTruthy();
    expect(replay.build).toEqual(first.build);
    expect(first.build.errorMessage).not.toContain('private');
    expect(f.builder.dispatch).toHaveBeenCalledOnce();
    await expect(f.service.download(first.build.id)).rejects.toMatchObject({
      code: 'FIRMWARE_BUILD_NOT_READY',
    });
  });
  it('führt bekannte laufende Builds nach Neustart fort und beendet nicht übertragene Anforderungen', async () => {
    const f = fixture();
    const first = await f.service.provision(f.request);
    const queued = {
      ...f.builds.get(first.build.id)!,
      id: randomUUID(),
      requestId: randomUUID(),
      status: 'QUEUED' as const,
    };
    f.builds.set(queued.id, queued);
    await f.service.onModuleInit();
    f.service.onModuleDestroy();
    expect((await f.service.getBuild(first.build.id)).status).toBe('READY');
    expect((await f.service.getBuild(first.build.id)).downloadUrl).toBe(
      `/firmware-builds/${first.build.id}/download`,
    );
    expect((await f.service.getBuild(queued.id)).status).toBe('FAILED');
    expect(f.builder.dispatch).toHaveBeenCalledOnce();
  });
  it('beendet verlorene und dauerhaft wartende Builder-Aufträge ohne endlose Warteschlange', async () => {
    const f = fixture();
    const first = await f.service.provision(f.request);
    f.builder.status.mockRejectedValue(new DomainError('FIRMWARE_BUILD_LOST', 'Lost job', 409));
    expect((await f.service.getBuild(first.build.id)).status).toBe('FAILED');
    const other = await f.service.provision({ ...f.request, requestId: randomUUID() });
    const record = f.builds.get(other.build.id)!;
    record.createdAt = new Date(Date.now() - 31 * 60000);
    f.builder.status.mockImplementation(async (id) => ({ id, status: 'BUILDING' }));
    expect((await f.service.getBuild(other.build.id)).status).toBe('FAILED');
  });
  it('ändert Namen ohne Build oder Aktorcommand und prüft Eingaben vor Seiteneffekten', async () => {
    const f = fixture();
    const first = await f.service.provision(f.request);
    expect(
      (await f.service.updateNode(first.node.id, { displayName: 'Tomaten' })).displayName,
    ).toBe('Tomaten');
    expect(f.builder.dispatch).toHaveBeenCalledOnce();
    await expect(
      f.service.provision({
        ...f.request,
        requestId: randomUUID(),
        hardware: { ...f.request.hardware, pump: { ...f.request.hardware.pump, pin: 34 } },
      }),
    ).rejects.toHaveProperty('name', 'ZodError');
    expect(f.nodes.size).toBe(1);
    expect(f.builder.dispatch).toHaveBeenCalledOnce();
  });
});

describe('Node entfernen mit erhaltenem Archiv und Credentialwiderruf', () => {
  async function ready() {
    const f = fixture();
    const result = await f.service.provision(f.request);
    await f.service.getBuild(result.build.id);
    return { ...f, nodeId: result.node.id, buildId: result.build.id };
  }
  it('archiviert ausschließlich verwaltete Nodes, erhält Mess-/Audit-/Buildhistorie und macht Retry idempotent', async () => {
    const f = await ready();
    const buildBefore = { ...f.builds.get(f.buildId)! };
    await f.service.deleteNode(f.nodeId);
    await f.service.deleteNode(f.nodeId);
    expect(f.nodes.get(f.nodeId)).toMatchObject({
      archivedAt: expect.any(Date),
      status: 'OFFLINE',
      nodeKey: expect.stringMatching(/^GB-/),
    });
    expect(f.builds.get(f.buildId)).toEqual(buildBefore);
    expect(
      f.audits.filter(
        (audit) => (audit as { data: { event: string } }).data.event === 'node.archived',
      ),
    ).toHaveLength(1);
    expect(f.revocation.commit).toHaveBeenCalledTimes(2);
    expect(f.revocation.rollback).not.toHaveBeenCalled();
    expect(f.builder.remove).toHaveBeenCalledWith(f.buildId);
    await expect(f.service.getBuild(f.buildId)).rejects.toMatchObject({
      code: 'FIRMWARE_BUILD_NOT_FOUND',
      status: 404,
    });
    await expect(f.service.download(f.buildId)).rejects.toMatchObject({ status: 404 });
    await expect(
      f.service.provision({ ...f.request, requestId: randomUUID() }, f.nodeId),
    ).rejects.toMatchObject({ code: 'NODE_NOT_FOUND', status: 404 });
    await expect(f.service.provision(f.request)).rejects.toMatchObject({
      code: 'NODE_NOT_FOUND',
      status: 404,
    });
    await expect(
      f.service.updateNode(f.nodeId, { displayName: 'Wiederbeleben' }),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('blockiert aktive Zuordnungen und Commands vor Credentialentzug', async () => {
    const f = await ready();
    f.db.plant.count.mockResolvedValue(1);
    await expect(f.service.deleteNode(f.nodeId)).rejects.toMatchObject({
      code: 'NODE_ASSIGNED',
      status: 409,
    });
    f.db.plant.count.mockResolvedValue(0);
    f.db.irrigationEvent.count.mockResolvedValue(1);
    await expect(f.service.deleteNode(f.nodeId)).rejects.toMatchObject({
      code: 'COMMAND_PENDING',
      status: 409,
    });
    f.db.irrigationEvent.count.mockResolvedValue(0);
    f.db.lightState.findUnique.mockResolvedValue({
      commandId: randomUUID(),
      confirmedAt: null,
      updatedAt: new Date(),
    } as never);
    await expect(f.service.deleteNode(f.nodeId)).rejects.toMatchObject({
      code: 'COMMAND_PENDING',
      status: 409,
    });
    expect(f.credentials.revoke).not.toHaveBeenCalled();
    expect(f.nodes.get(f.nodeId)?.archivedAt).toBeNull();
  });
  it('blockiert Compilerjobs, unbekannte UUIDs und Legacy-Nodes ohne PROVISION-Eigentum', async () => {
    const f = fixture();
    const node = await f.service.provision(f.request);
    await expect(f.service.deleteNode(node.node.id)).rejects.toMatchObject({
      code: 'FIRMWARE_BUILD_PENDING',
      status: 409,
    });
    await expect(f.service.deleteNode(randomUUID())).rejects.toMatchObject({
      code: 'NODE_NOT_FOUND',
      status: 404,
    });
    f.builds.clear();
    await expect(f.service.deleteNode(node.node.id)).rejects.toMatchObject({
      code: 'NODE_NOT_MANAGED',
      status: 409,
    });
    expect(f.credentials.revoke).not.toHaveBeenCalled();
  });
  it('ignoriert historische archivierte Pflanzenzuordnungen, statt unsichtbare Zuordnung zu verlangen', async () => {
    const f = await ready();
    f.db.plant.count.mockImplementation(async ({ where }: { where: { archivedAt?: null } }) =>
      where.archivedAt === null ? 0 : 1,
    );
    await f.service.deleteNode(f.nodeId);
    expect(f.db.plant.count).toHaveBeenCalledWith({
      where: { nodeId: f.nodeId, archivedAt: null },
    });
    expect(f.nodes.get(f.nodeId)?.archivedAt).toBeInstanceOf(Date);
  });
  it('behält bei FS-Fehlern aktiven DB-Zustand und stellt die Datei bei DB-Abbruch wieder her', async () => {
    const f = await ready();
    f.credentials.revoke.mockRejectedValueOnce(
      new DomainError('NODE_CREDENTIALS_UNAVAILABLE', 'Cannot revoke', 503),
    );
    await expect(f.service.deleteNode(f.nodeId)).rejects.toMatchObject({
      code: 'NODE_CREDENTIALS_UNAVAILABLE',
      status: 503,
    });
    expect(f.nodes.get(f.nodeId)?.archivedAt).toBeNull();
    f.db.auditEvent.create.mockRejectedValueOnce(new Error('DB write failed'));
    await expect(f.service.deleteNode(f.nodeId)).rejects.toThrow('DB write failed');
    expect(f.revocation.rollback).toHaveBeenCalledOnce();
    expect(f.revocation.commit).not.toHaveBeenCalled();
    expect(f.nodes.get(f.nodeId)?.archivedAt).toBeNull();
    await f.service.deleteNode(f.nodeId);
    expect(f.revocation.commit).toHaveBeenCalledOnce();
  });
  it('hält Builderfehler privat, archiviert dennoch und versucht Cleanup bei Retry erneut', async () => {
    const f = await ready();
    f.builder.remove.mockRejectedValue(new Error('private credentials in upstream'));
    await f.service.deleteNode(f.nodeId);
    await f.service.deleteNode(f.nodeId);
    expect(f.nodes.get(f.nodeId)?.archivedAt).toBeInstanceOf(Date);
    expect(f.builder.remove).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(f.audits)).not.toContain('private credentials');
  });
  it('lässt archivierte Nodes nicht erneut Pflanzen zuweisen', async () => {
    const f = await ready();
    await f.service.deleteNode(f.nodeId);
    const core = new CoreService(
      f.db as unknown as PrismaService,
      {} as ConfigService,
      f.realtime as unknown as RealtimeService,
    );
    await expect(
      core.createPlant({
        name: 'Tomate',
        species: 'Tomate',
        profileKey: 'tomato',
        nodeId: f.nodeId,
      }),
    ).rejects.toMatchObject({ code: 'NODE_NOT_FOUND', status: 404 });
    expect(f.db.plant.create).not.toHaveBeenCalled();
  });
});

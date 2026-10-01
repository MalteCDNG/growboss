import 'reflect-metadata';
import { topics } from '@growboss/contracts';
import { defaultNodeHardware } from '@growboss/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IngestionService } from '../src/modules/core/infrastructure/ingestion.service';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { MqttService } from '../src/infrastructure/mqtt.service';
import { MetricsService } from '../src/infrastructure/metrics.service';
import { ConfigService } from '../src/infrastructure/config.service';
import { RealtimeService } from '../src/infrastructure/realtime.service';
import { StructuredLogger } from '../src/common/logging';
import { IrrigationService } from '../src/modules/irrigation/application/irrigation.service';
import { AutomationService } from '../src/modules/irrigation/application/automation.service';
import { LightingService } from '../src/modules/lighting/application/lighting.service';

function fixture() {
  const db = {
    node: {
      upsert: vi.fn().mockResolvedValue({ id: 'node', nodeKey: 'GB-01' }),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    device: { upsert: vi.fn() },
    lightState: { updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) =>
    callback(db),
  );
  const metric = { inc: vi.fn() };
  const irrigation = { handleResult: vi.fn() };
  const lighting = { handleResult: vi.fn() };
  const mqtt = { publishClock: vi.fn() };
  const service = new IngestionService(
    db as unknown as PrismaService,
    mqtt as unknown as MqttService,
    { received: metric } as unknown as MetricsService,
    { value: { sensorFreshnessSeconds: 60 } } as ConfigService,
    { emit: vi.fn() } as unknown as RealtimeService,
    { event: vi.fn() } as unknown as StructuredLogger,
    irrigation as unknown as IrrigationService,
    {} as AutomationService,
    lighting as unknown as LightingService,
  );
  return { service, db, metric, irrigation, lighting, mqtt };
}
const status = {
  nodeId: 'GB-01',
  firmwareVersion: '1.0',
  uptimeSeconds: 30,
  capabilities: ['irrigation.pump'],
};
describe('MQTT router/runtime validation', () => {
  it('ignoriert archivierte Node-Identitäten ohne Discovery oder Leaseerneuerung', async () => {
    const f = fixture();
    f.db.node.findUnique.mockResolvedValue({
      id: 'node',
      nodeKey: 'GB-01',
      archivedAt: new Date(),
    } as never);
    await f.service.handle(topics.status('GB-01'), Buffer.from(JSON.stringify(status)));
    await f.service.handle(
      topics.status('GB-01'),
      Buffer.from(JSON.stringify({ ...status, status: 'OFFLINE' })),
      true,
    );
    expect(f.db.node.upsert).not.toHaveBeenCalled();
    expect(f.db.device.upsert).not.toHaveBeenCalled();
    expect(f.mqtt.publishClock).not.toHaveBeenCalled();
    expect(f.metric.inc).toHaveBeenCalledWith({ kind: 'status', result: 'ignored' });
  });
  it('invalidates confirmed lights on startup, offline/reconnect and node reboot', async () => {
    const f = fixture();
    const send = (value: typeof status & { status?: string }) =>
      f.service.handle(topics.status('GB-01'), Buffer.from(JSON.stringify(value)));
    await send(status);
    expect(f.db.lightState.updateMany).toHaveBeenCalledTimes(1);
    await send({ ...status, uptimeSeconds: 31 });
    expect(f.db.lightState.updateMany).toHaveBeenCalledTimes(1);
    await send({ ...status, uptimeSeconds: 1 });
    expect(f.db.lightState.updateMany).toHaveBeenCalledTimes(2);
    await send({ ...status, status: 'OFFLINE' });
    await send({ ...status, status: 'ONLINE' });
    expect(f.db.lightState.updateMany).toHaveBeenCalledTimes(4);
    expect(f.db.lightState.updateMany).toHaveBeenLastCalledWith({
      where: { nodeId: 'node' },
      data: { confirmedAt: null, commandId: null, updatedAt: new Date(0) },
    });
  });
  afterEach(() => vi.clearAllMocks());
  it('discovers valid status and creates disabled actuators', async () => {
    const f = fixture();
    await f.service.handle(topics.status('GB-01'), Buffer.from(JSON.stringify(status)));
    expect(f.db.node.upsert).toHaveBeenCalledOnce();
    expect(f.db.device.upsert.mock.calls[0]?.[0].create.enabled).toBe(false);
    expect(f.metric.inc).toHaveBeenCalledWith({ kind: 'status', result: 'accepted' });
    expect(f.mqtt.publishClock).toHaveBeenCalledWith('GB-01');
    expect(f.db.node.upsert.mock.calls[0]?.[0].update).not.toHaveProperty('displayName');
  });
  it('übernimmt die angeforderte Pumpenkalibrierung nur bei der ersten Geräteentdeckung und lässt den Aktor gesperrt', async () => {
    const f = fixture();
    const hardware = defaultNodeHardware('esp32', true);
    hardware.pump.flowMlPerSecond = 12.5;
    f.db.node.upsert.mockResolvedValue({ id: 'node', nodeKey: 'GB-01', hardware } as never);
    await f.service.handle(topics.status('GB-01'), Buffer.from(JSON.stringify(status)));
    expect(f.db.device.upsert.mock.calls[0]?.[0]).toMatchObject({
      create: { enabled: false, metadata: { calibrationMlPerSecond: 12.5 } },
      update: {},
    });
    expect(f.mqtt.publishClock).toHaveBeenCalledOnce();
    await f.service.handle(
      topics.status('GB-01'),
      Buffer.from(JSON.stringify({ ...status, status: 'OFFLINE' })),
    );
    expect(f.mqtt.publishClock).toHaveBeenCalledOnce();
  });
  it('rejects topic/payload mismatch before writes', async () => {
    const f = fixture();
    await f.service.handle(topics.status('GB-02'), Buffer.from(JSON.stringify(status)));
    expect(f.db.node.upsert).not.toHaveBeenCalled();
    expect(f.metric.inc).toHaveBeenCalledWith({ kind: 'status', result: 'rejected' });
  });
  it('ignores retained online presence and retained command results', async () => {
    const f = fixture();
    await f.service.handle(topics.status('GB-01'), Buffer.from(JSON.stringify(status)), true);
    await f.service.handle(topics.events('GB-01'), Buffer.from('{}'), true);
    expect(f.db.node.upsert).not.toHaveBeenCalled();
    expect(f.irrigation.handleResult).not.toHaveBeenCalled();
  });
  it('rejects malformed JSON without allowing an exception to escape', async () => {
    const f = fixture();
    await expect(
      f.service.handle(topics.telemetry('GB-01'), Buffer.from('{invalid')),
    ).resolves.toBeUndefined();
    expect(f.metric.inc).toHaveBeenCalledWith({ kind: 'telemetry', result: 'rejected' });
  });
  it('routes validated results with topic node identity for correlation', async () => {
    const f = fixture();
    const result = {
      commandId: '00000000-0000-4000-8000-000000000001',
      type: 'irrigation.dispense.completed',
      success: true,
      payload: { requestedMl: 150, actualMl: 149 },
    };
    await f.service.handle(topics.events('GB-01'), Buffer.from(JSON.stringify(result)));
    expect(f.irrigation.handleResult).toHaveBeenCalledWith('GB-01', result);
  });
});

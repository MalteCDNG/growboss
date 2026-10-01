import { describe, expect, it, vi } from 'vitest';
import { IrrigationService } from '../src/modules/irrigation/application/irrigation.service';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { ConfigService } from '../src/infrastructure/config.service';
import { MqttService } from '../src/infrastructure/mqtt.service';
import { MetricsService } from '../src/infrastructure/metrics.service';
import { RealtimeService } from '../src/infrastructure/realtime.service';
import { StructuredLogger } from '../src/common/logging';
import type { CommandResult } from '@growboss/contracts';

const commandId = '00000000-0000-4000-8000-000000000100';
function fixture(status = 'SENT') {
  const event = {
    id: 'event',
    commandId,
    plantId: 'plant',
    nodeId: 'node',
    node: { nodeKey: 'GB-01' },
    requestedMl: 150,
    status,
  };
  const tx = {
    irrigationEvent: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    auditEvent: { create: vi.fn() },
  };
  const db = {
    irrigationEvent: { findUnique: vi.fn().mockResolvedValue(event) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<number>) => callback(tx)),
  };
  const failures = { inc: vi.fn() };
  const realtime = { emit: vi.fn() };
  const service = new IrrigationService(
    db as unknown as PrismaService,
    {} as ConfigService,
    {} as MqttService,
    { failures } as unknown as MetricsService,
    realtime as unknown as RealtimeService,
    { event: vi.fn() } as unknown as StructuredLogger,
  );
  return { service, db, tx, failures, realtime };
}
function result(overrides: Partial<CommandResult> = {}): CommandResult {
  return {
    commandId,
    type: 'irrigation.dispense.completed',
    success: true,
    payload: { requestedMl: 150, actualMl: 148 },
    ...overrides,
  };
}
describe('Irrigation command correlation and replay safety', () => {
  it('requires the result topic identity to match the reserved node', async () => {
    const f = fixture();
    await f.service.handleResult('OTHER-NODE', result());
    expect(f.db.$transaction).not.toHaveBeenCalled();
  });
  it.each(['COMPLETED', 'FAILED', 'TIMED_OUT'])(
    'does not rewrite terminal %s events',
    async (status) => {
      const f = fixture(status);
      await f.service.handleResult('GB-01', result());
      expect(f.db.$transaction).not.toHaveBeenCalled();
    },
  );
  it('rejects a mismatched requested amount', async () => {
    const f = fixture();
    await expect(
      f.service.handleResult('GB-01', result({ payload: { requestedMl: 149, actualMl: 149 } })),
    ).rejects.toMatchObject({ code: 'INVALID_COMMAND_RESULT' });
    expect(f.db.$transaction).not.toHaveBeenCalled();
  });
  it('updates only outstanding, non-expired commands and records the result audit', async () => {
    const f = fixture();
    await f.service.handleResult('GB-01', result());
    expect(f.tx.irrigationEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['PENDING', 'SENT'] },
          expiresAt: { gte: expect.any(Date) },
        }),
        data: expect.objectContaining({ status: 'COMPLETED', actualMl: 148 }),
      }),
    );
    expect(f.tx.auditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ event: 'action.confirmed', commandId }),
      }),
    );
  });
  it('flags over-delivery while preserving actual volume for the daily budget', async () => {
    const f = fixture();
    await f.service.handleResult('GB-01', result({ payload: { requestedMl: 150, actualMl: 160 } }));
    expect(f.tx.irrigationEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', actualMl: 160 }),
      }),
    );
    expect(f.failures.inc).toHaveBeenCalledOnce();
  });
  it('does not duplicate audits when an atomic update loses a race', async () => {
    const f = fixture();
    f.tx.irrigationEvent.updateMany.mockResolvedValue({ count: 0 });
    await f.service.handleResult('GB-01', result());
    expect(f.tx.auditEvent.create).not.toHaveBeenCalled();
    expect(f.realtime.emit).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { CoreService } from '../src/modules/core/application/core.service';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { ConfigService } from '../src/infrastructure/config.service';
import { RealtimeService } from '../src/infrastructure/realtime.service';

function fixture(pending = 0) {
  const tx = {
    plant: {
      findUnique: vi.fn().mockResolvedValue({ id: 'plant', nodeId: 'node', archivedAt: null }),
      update: vi.fn(),
    },
    irrigationEvent: { count: vi.fn().mockResolvedValue(pending), deleteMany: vi.fn() },
    automationRule: { updateMany: vi.fn() },
    lightSchedule: { updateMany: vi.fn() },
    auditEvent: { create: vi.fn() },
    $queryRaw: vi.fn(),
  };
  const db = {
    $transaction: vi.fn(async (callback: (value: typeof tx) => Promise<void>) => callback(tx)),
  };
  const realtime = { emit: vi.fn() };
  const service = new CoreService(
    db as unknown as PrismaService,
    {} as ConfigService,
    realtime as unknown as RealtimeService,
  );
  return { service, tx, realtime };
}
describe('Plant archival preserves hardware and history safety', () => {
  it('frees assignment, disables schedules and records archive without deleting irrigation history', async () => {
    const f = fixture();
    await f.service.deletePlant('plant');
    expect(f.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(f.tx.plant.update).toHaveBeenCalledWith({
      where: { id: 'plant' },
      data: { nodeId: null, archivedAt: expect.any(Date) },
    });
    expect(f.tx.automationRule.updateMany).toHaveBeenCalledWith({
      where: { plantId: 'plant' },
      data: { enabled: false },
    });
    expect(f.tx.lightSchedule.updateMany).toHaveBeenCalledWith({
      where: { plantId: 'plant' },
      data: { enabled: false },
    });
    expect(f.tx.irrigationEvent.deleteMany).not.toHaveBeenCalled();
    expect(f.tx.auditEvent.create).toHaveBeenCalledWith({
      data: { module: 'core', event: 'plant.archived', plantId: 'plant', nodeId: 'node' },
    });
    expect(f.realtime.emit).toHaveBeenCalledWith(
      'plant.deleted',
      { id: 'plant' },
      { plantId: 'plant' },
    );
  });
  it('blocks deletion while an irrigation is outstanding', async () => {
    const f = fixture(1);
    await expect(f.service.deletePlant('plant')).rejects.toMatchObject({ code: 'COMMAND_PENDING' });
    expect(f.tx.plant.update).not.toHaveBeenCalled();
    expect(f.tx.automationRule.updateMany).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { CoreService } from '../src/modules/core/application/core.service';
import { AutomationService } from '../src/modules/irrigation/application/automation.service';
import { resolvePlantProfile } from '../src/infrastructure/plant-profiles';
import type { PrismaService } from '../src/infrastructure/prisma.service';
import type { ConfigService } from '../src/infrastructure/config.service';
import type { RealtimeService } from '../src/infrastructure/realtime.service';
import type { IrrigationService } from '../src/modules/irrigation/application/irrigation.service';
import type { StructuredLogger } from '../src/common/logging';

const profile = {
  key: 'basilikum',
  name: 'Basilikum',
  irrigation: {
    moisture: { targetMin: 45, targetMax: 70 },
    limits: { maxPerCycleMl: 50, minimumIntervalMinutes: 180, maxPerDayMl: 200 },
  },
};
function fixture() {
  const store = new Map<string, unknown>();
  const archived = new Set<string>();
  const transaction = vi.fn();
  const db = {
    $transaction: transaction,
    $queryRaw: vi.fn(),
    plantProfile: {
      findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
        store.has(where.key)
          ? {
              key: where.key,
              definition: store.get(where.key),
              archivedAt: archived.has(where.key) ? new Date() : null,
            }
          : null,
      ),
      findMany: vi.fn(async () =>
        Array.from(store, ([key, definition]) => ({ key, definition })).filter(
          (item) => !archived.has(item.key),
        ),
      ),
      update: vi.fn(async ({ where }: { where: { key: string } }) => {
        archived.add(where.key);
      }),
      create: vi.fn(async ({ data }: { data: { key: string; definition: unknown } }) => {
        if (store.has(data.key))
          throw new Prisma.PrismaClientKnownRequestError('Unique violation', {
            code: 'P2002',
            clientVersion: '6',
          });
        store.set(data.key, data.definition);
        return data;
      }),
    },
    plant: {
      findUnique: vi.fn(async () => ({ profileKey: profile.key, archivedAt: null })),
      count: vi.fn().mockResolvedValue(0),
    },
    automationRule: { create: vi.fn() },
  };
  transaction.mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) =>
    callback(db),
  );
  const emit = vi.fn();
  const service = new CoreService(
    db as unknown as PrismaService,
    { value: { mqttUrl: 'mqtt://localhost' } } as ConfigService,
    { emit } as unknown as RealtimeService,
  );
  return { db, service, emit };
}
describe('Dauerhafte Pflanzenprofile', () => {
  it('speichert ein Profil und liest es ohne Prozesscache wieder für Einstellungen und Sicherheit', async () => {
    const f = fixture();
    await expect(f.service.createProfile(profile)).resolves.toEqual(profile);
    expect((await f.service.settings()).profiles.map((p) => p.key)).toEqual([
      'tomato',
      'basilikum',
    ]);
    expect(await resolvePlantProfile(f.db as unknown as PrismaService, profile.key)).toEqual(
      profile,
    );
    expect(f.emit).toHaveBeenCalledWith('profile.created', profile);
  });
  it('verhindert das Überschreiben von Standardprofilen und parallele doppelte Schlüssel', async () => {
    const f = fixture();
    await expect(f.service.createProfile({ ...profile, key: 'tomato' })).rejects.toMatchObject({
      code: 'PROFILE_EXISTS',
      status: 409,
    });
    const outcomes = await Promise.allSettled([
      f.service.createProfile(profile),
      f.service.createProfile(profile),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((o) => o.status === 'rejected')).toMatchObject({
      reason: { code: 'PROFILE_EXISTS' },
    });
    expect(f.emit).toHaveBeenCalledTimes(1);
  });
  it('weist ungültige Grenzen und fremde Felder vor einem Datenbankwrite ab', async () => {
    const f = fixture();
    for (const bad of [
      {
        ...profile,
        irrigation: { ...profile.irrigation, moisture: { targetMin: 90, targetMax: 20 } },
      },
      { ...profile, unexpected: true },
      {
        ...profile,
        irrigation: {
          ...profile.irrigation,
          limits: { ...profile.irrigation.limits, maxPerDayMl: 10 },
        },
      },
    ])
      await expect(f.service.createProfile(bad)).rejects.toHaveProperty('name', 'ZodError');
    expect(f.db.plantProfile.create).not.toHaveBeenCalled();
    await expect(
      resolvePlantProfile(f.db as unknown as PrismaService, 'missing'),
    ).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
  });
  it('verwendet eigene Vorgangsgrenzen beim Anlegen von Automationen', async () => {
    const f = fixture();
    await f.service.createProfile(profile);
    const service = new AutomationService(
      f.db as unknown as PrismaService,
      {} as IrrigationService,
      {} as ConfigService,
      {} as StructuredLogger,
    );
    await expect(
      service.createRule('plant', {
        module: 'irrigation',
        name: 'Zu viel',
        condition: { measurement: 'soil_moisture', operator: 'lt', threshold: 40 },
        action: { type: 'irrigation.dispense', amountMl: 100 },
        cooldownSeconds: 180,
      }),
    ).rejects.toMatchObject({ code: 'IRRIGATION_LIMIT_EXCEEDED' });
    expect(f.db.automationRule.create).not.toHaveBeenCalled();
  });
  it('archiviert unbenutzte Profile idempotent und entfernt sie aus Auswahl und Sicherheitsauflösung', async () => {
    const f = fixture();
    await f.service.createProfile(profile);
    await f.service.deleteProfile(profile.key);
    await f.service.deleteProfile(profile.key);
    expect(f.db.plantProfile.update).toHaveBeenCalledOnce();
    expect((await f.service.settings()).profiles.map((p) => p.key)).toEqual(['tomato']);
    await expect(
      resolvePlantProfile(f.db as unknown as PrismaService, profile.key),
    ).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
    expect(f.db.$queryRaw).toHaveBeenCalled();
  });
  it('schützt Standardprofile, verwendete Profile und ungültige Schlüssel', async () => {
    const f = fixture();
    await f.service.createProfile(profile);
    await expect(f.service.deleteProfile('tomato')).rejects.toMatchObject({
      code: 'PROFILE_PROTECTED',
    });
    f.db.plant.count.mockResolvedValue(1);
    await expect(f.service.deleteProfile(profile.key)).rejects.toMatchObject({
      code: 'PROFILE_IN_USE',
    });
    await expect(f.service.deleteProfile('missing')).rejects.toMatchObject({
      code: 'PROFILE_NOT_FOUND',
      status: 404,
    });
    await expect(f.service.deleteProfile('../bad')).rejects.toHaveProperty('name', 'ZodError');
    expect(f.db.plantProfile.update).not.toHaveBeenCalled();
  });
});

import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreService } from '../src/modules/core/application/core.service';
import { resolvePlantProfile, lockAssignableProfile } from '../src/infrastructure/plant-profiles';
import type { PrismaService } from '../src/infrastructure/prisma.service';
import type { ConfigService } from '../src/infrastructure/config.service';
import type { RealtimeService } from '../src/infrastructure/realtime.service';

const databaseTests = process.env.RUN_PROFILE_INTEGRATION === '1' ? describe : describe.skip;
databaseTests('Pflanzenprofile in isoliertem PostgreSQL-Schema', () => {
  const schema = `profile_test_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let database: PrismaClient;
  let restarted: PrismaClient;
  let url: string;
  const profile = {
    key: 'qa-basilikum',
    name: 'QA Basilikum',
    irrigation: {
      moisture: { targetMin: 45, targetMax: 70 },
      limits: { maxPerCycleMl: 80, minimumIntervalMinutes: 180, maxPerDayMl: 320 },
    },
  };
  const service = (db: PrismaClient) =>
    new CoreService(
      db as PrismaService,
      { value: { mqttUrl: 'mqtt://localhost' } } as ConfigService,
      { emit: () => undefined } as unknown as RealtimeService,
    );
  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    const migration = readFileSync(
      'prisma/migrations/202610010007_plant_profiles/migration.sql',
      'utf8',
    );
    await admin.$executeRawUnsafe(
      migration.replace('CREATE TABLE "PlantProfile"', `CREATE TABLE "${schema}"."PlantProfile"`),
    );
    await admin.$executeRawUnsafe(
      readFileSync('prisma/migrations/202610010008_profile_archival/migration.sql', 'utf8').replace(
        'ALTER TABLE "PlantProfile"',
        `ALTER TABLE "${schema}"."PlantProfile"`,
      ),
    );
    await admin.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."Plant" ("id" UUID PRIMARY KEY, "profileKey" TEXT NOT NULL, "archivedAt" TIMESTAMPTZ)`,
    );
    const scoped = new URL(process.env.DATABASE_URL!);
    scoped.searchParams.set('schema', schema);
    url = scoped.toString();
    database = new PrismaClient({ datasourceUrl: url });
  });
  afterAll(async () => {
    await database?.$disconnect();
    await restarted?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });
  it('wendet die echte Migration an, verhindert Duplikate und liest nach neuem Client dieselben Grenzen', async () => {
    const results = await Promise.allSettled([
      service(database).createProfile(profile),
      service(database).createProfile(profile),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'PROFILE_EXISTS', status: 409 },
    });
    await database.$disconnect();
    restarted = new PrismaClient({ datasourceUrl: url });
    expect((await service(restarted).settings()).profiles).toContainEqual({
      ...profile,
      canDelete: true,
    });
    expect(await resolvePlantProfile(restarted as PrismaService, profile.key)).toEqual(profile);
    expect(await restarted.plantProfile.count()).toBe(1);
    await restarted.$executeRawUnsafe(
      `INSERT INTO "${schema}"."Plant" ("id", "profileKey") VALUES ('00000000-0000-4000-8000-000000000010', 'qa-basilikum')`,
    );
    await expect(service(restarted).deleteProfile(profile.key)).rejects.toMatchObject({
      code: 'PROFILE_IN_USE',
    });
    await restarted.$executeRawUnsafe(`UPDATE "${schema}"."Plant" SET "archivedAt" = NOW()`);
    await service(restarted).deleteProfile(profile.key);
    await service(restarted).deleteProfile(profile.key);
    expect((await service(restarted).settings()).profiles.some((p) => p.key === profile.key)).toBe(
      false,
    );
    await expect(
      resolvePlantProfile(restarted as PrismaService, profile.key),
    ).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
    expect(await restarted.plantProfile.count()).toBe(1);
  });
  it('erhält bearbeitete Standardprofile nach einem neuen Datenbankclient', async () => {
    const { key: _key, ...definition } = profile;
    await service(restarted).updateProfile('tomato', definition);
    const nextClient = new PrismaClient({ datasourceUrl: url });
    try {
      expect(await resolvePlantProfile(nextClient as PrismaService, 'tomato')).toEqual({
        key: 'tomato',
        ...definition,
      });
      const profiles = (await service(nextClient).settings()).profiles.filter(
        (item) => item.key === 'tomato',
      );
      expect(profiles).toEqual([{ key: 'tomato', ...definition, canDelete: false }]);
    } finally {
      await nextClient.$disconnect();
    }
  });
  it('serialisiert Profilarchivierung gegen eine parallele Pflanzenzuordnung', async () => {
    const race = { ...profile, key: 'qa-race' };
    await service(restarted).createProfile(race);
    let acquired!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const proceed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const assignment = restarted.$transaction(async (tx) => {
      await lockAssignableProfile(tx, race.key);
      acquired();
      await proceed;
      await tx.$executeRawUnsafe(
        `INSERT INTO "${schema}"."Plant" ("id", "profileKey") VALUES ('00000000-0000-4000-8000-000000000011', 'qa-race')`,
      );
    });
    await locked;
    const deletion = service(restarted)
      .deleteProfile(race.key)
      .then(
        () => 'deleted',
        (error) => error.code,
      );
    release();
    await assignment;
    expect(await deletion).toBe('PROFILE_IN_USE');
    expect(await resolvePlantProfile(restarted as PrismaService, race.key)).toEqual(race);
  });
});

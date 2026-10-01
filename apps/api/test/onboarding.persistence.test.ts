import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OnboardingService } from '../src/modules/core/application/onboarding.service';
import { PrismaService } from '../src/infrastructure/prisma.service';

// A private schema isolates this opt-in check from the real installation marker.
const describeDatabase = process.env.RUN_ONBOARDING_INTEGRATION === '1' ? describe : describe.skip;
describeDatabase('Onboarding-Persistenz in echtem PostgreSQL', () => {
  const schema = `onboarding_test_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let first: PrismaClient;
  let restarted: PrismaClient;
  let databaseUrl: string;
  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    await admin.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."SetupState" ("id" TEXT PRIMARY KEY CHECK ("id" = 'installation'), "completedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    );
    const url = new URL(process.env.DATABASE_URL ?? '');
    url.searchParams.set('schema', schema);
    databaseUrl = url.toString();
    first = new PrismaClient({ datasourceUrl: databaseUrl });
    await first.$connect();
  });
  afterAll(async () => {
    await first?.$disconnect();
    await restarted?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });
  it('schreibt beim Lesen nicht, bewahrt den Zeitpunkt parallel und überlebt einen neuen DB-Client', async () => {
    const service = new OnboardingService(first as PrismaService);
    expect(await service.getState()).toEqual({ completed: false, completedAt: null });
    expect(await first.setupState.count()).toBe(0);
    const completions = await Promise.all([
      service.complete(),
      service.complete(),
      service.complete(),
    ]);
    expect(completions.every((state) => state.completedAt === completions[0]?.completedAt)).toBe(
      true,
    );
    expect(await first.setupState.count()).toBe(1);
    await first.$disconnect();
    restarted = new PrismaClient({ datasourceUrl: databaseUrl });
    await restarted.$connect();
    const freshService = new OnboardingService(restarted as PrismaService);
    expect(await freshService.getState()).toEqual(completions[0]);
    expect(await freshService.complete()).toEqual(completions[0]);
    expect(await restarted.setupState.count()).toBe(1);
    expect(Object.keys(await freshService.getState()).sort()).toEqual(['completed', 'completedAt']);
  });
});

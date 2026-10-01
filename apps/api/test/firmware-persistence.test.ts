import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const describeDatabase =
  process.env.RUN_FIRMWARE_PERSISTENCE_INTEGRATION === '1' ? describe : describe.skip;
describeDatabase('Firmware-Buildmigration und Idempotenz in isoliertem PostgreSQL', () => {
  const schema = `firmware_persistence_test_${randomUUID().replaceAll('-', '')}`;
  const nodeId = randomUUID();
  let admin: PrismaClient;
  let first: PrismaClient;
  let restarted: PrismaClient;
  let databaseUrl: string;
  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    await admin.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."Node" ("id" UUID PRIMARY KEY,"nodeKey" TEXT UNIQUE NOT NULL,"displayName" TEXT NOT NULL,"capabilities" TEXT[] NOT NULL)`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO "${schema}"."Node" VALUES ($1::uuid,'GB-PRIVATE-MIGRATION','Bestehender Node',ARRAY['irrigation.pump'])`,
      nodeId,
    );
    await admin.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."SetupState" ("id" TEXT PRIMARY KEY,"completedAt" TIMESTAMPTZ NOT NULL)`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO "${schema}"."SetupState" VALUES ('installation','2026-10-01T12:00:00Z')`,
    );
    const source = readFileSync(
      resolve('prisma/migrations/202610010005_firmware_builds/migration.sql'),
      'utf8',
    );
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      for (const statement of source
        .split(';')
        .map((value) => value.trim())
        .filter(Boolean))
        await tx.$executeRawUnsafe(statement);
    });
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
  it('erhält bestehende Nodes/Setup und speichert pro requestId dauerhaft genau einen Build ohne Netzwerkpasswörter', async () => {
    const nodes = await admin.$queryRawUnsafe<
      Array<{ displayName: string; capabilities: string[]; board: null; hardware: null }>
    >(`SELECT "displayName","capabilities","board","hardware" FROM "${schema}"."Node"`);
    expect(nodes).toEqual([
      {
        displayName: 'Bestehender Node',
        capabilities: ['irrigation.pump'],
        board: null,
        hardware: null,
      },
    ]);
    const marker = await admin.$queryRawUnsafe<Array<{ completedAt: Date }>>(
      `SELECT "completedAt" FROM "${schema}"."SetupState" WHERE "id"='installation'`,
    );
    expect(marker[0]?.completedAt.toISOString()).toBe('2026-10-01T12:00:00.000Z');
    const requestId = randomUUID();
    const data = {
      requestId,
      nodeId,
      board: 'esp32',
      requestKind: 'PROVISION',
      status: 'BUILDING' as const,
    };
    const results = await Promise.allSettled([
      first.firmwareBuild.create({ data }),
      first.firmwareBuild.create({ data }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await first.firmwareBuild.count()).toBe(1);
    const saved = await first.firmwareBuild.findUniqueOrThrow({ where: { requestId } });
    await first.$disconnect();
    restarted = new PrismaClient({ datasourceUrl: databaseUrl });
    await restarted.$connect();
    expect(await restarted.firmwareBuild.findUnique({ where: { requestId } })).toEqual(saved);
    const columns = await admin.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name IN ('Node','FirmwareBuild')`,
      schema,
    );
    expect(columns.some((column) => /password|ssid|credential/i.test(column.column_name))).toBe(
      false,
    );
    const after = await admin.$queryRawUnsafe<Array<{ completedAt: Date }>>(
      `SELECT "completedAt" FROM "${schema}"."SetupState" WHERE "id"='installation'`,
    );
    expect(after).toEqual(marker);
  });
  it('Migration006 erhält bestehende Daten und persistiert den Archivmarker ohne Identitätsfreigabe', async () => {
    const before = await admin.$queryRawUnsafe<Array<{ row: Record<string, unknown> }>>(
      `SELECT to_jsonb(record) AS row FROM "${schema}"."Node" AS record WHERE "id"=$1::uuid`,
      nodeId,
    );
    const buildsBefore = await admin.$queryRawUnsafe<Array<{ row: Record<string, unknown> }>>(
      `SELECT to_jsonb(record) AS row FROM "${schema}"."FirmwareBuild" AS record ORDER BY "id"`,
    );
    const setupBefore = await admin.$queryRawUnsafe<Array<{ completedAt: Date }>>(
      `SELECT "completedAt" FROM "${schema}"."SetupState" WHERE "id"='installation'`,
    );
    const source = readFileSync(
      resolve('prisma/migrations/202610010006_node_archival/migration.sql'),
      'utf8',
    );
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      for (const statement of source
        .split(';')
        .map((value) => value.trim())
        .filter(Boolean))
        await tx.$executeRawUnsafe(statement);
    });
    const after = await admin.$queryRawUnsafe<Array<{ row: Record<string, unknown> }>>(
      `SELECT to_jsonb(record) AS row FROM "${schema}"."Node" AS record WHERE "id"=$1::uuid`,
      nodeId,
    );
    expect(after).toEqual([{ row: { ...before[0]!.row, archivedAt: null } }]);
    const archivedAt = new Date('2026-10-01T15:00:00.000Z');
    await admin.$executeRawUnsafe(
      `UPDATE "${schema}"."Node" SET "archivedAt"=$1 WHERE "id"=$2::uuid`,
      archivedAt,
      nodeId,
    );
    const reader = new PrismaClient({ datasourceUrl: databaseUrl });
    try {
      await reader.$connect();
      const persisted = await reader.$queryRawUnsafe<
        Array<{ id: string; nodeKey: string; archivedAt: Date }>
      >(`SELECT "id","nodeKey","archivedAt" FROM "${schema}"."Node" WHERE "id"=$1::uuid`, nodeId);
      expect(persisted).toEqual([{ id: nodeId, nodeKey: 'GB-PRIVATE-MIGRATION', archivedAt }]);
      expect(
        await reader.$queryRawUnsafe(
          `SELECT "id" FROM "${schema}"."Node" WHERE "archivedAt" IS NULL`,
        ),
      ).toEqual([]);
      await expect(
        reader.$executeRawUnsafe(
          `INSERT INTO "${schema}"."Node" ("id","nodeKey","displayName","capabilities") VALUES ($1::uuid,'GB-PRIVATE-MIGRATION','Kein Revival',ARRAY[]::text[])`,
          randomUUID(),
        ),
      ).rejects.toMatchObject({ code: 'P2010', meta: { code: '23505' } });
    } finally {
      await reader.$disconnect();
    }
    expect(
      await admin.$queryRawUnsafe(
        `SELECT to_jsonb(record) AS row FROM "${schema}"."FirmwareBuild" AS record ORDER BY "id"`,
      ),
    ).toEqual(buildsBefore);
    expect(
      await admin.$queryRawUnsafe(
        `SELECT "completedAt" FROM "${schema}"."SetupState" WHERE "id"='installation'`,
      ),
    ).toEqual(setupBefore);
  });
});

import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migration = readFileSync(
  resolve('prisma/migrations/202610010004_functional_modules/migration.sql'),
  'utf8',
);
// Derive legacy fixture identifiers from the migration's explicit mapping.
// All application contracts and test expectations use the functional identifiers.
const legacyIdentifiers = [...migration.matchAll(/\('([^']+)', '([^']+)'\)/g)].map(
  (match) => match[1]!,
);
const fixtures = ['irrigation', 'lighting', 'climate', 'nutrients'].map((functional, index) => {
  const legacy = legacyIdentifiers[index];
  if (!legacy) throw new Error('Für den PostgreSQL-Test fehlt eine frühere Modulkennung.');
  return { functional, legacy, suffix: ['pump', 'led', 'temperature', 'ec'][index] };
});

function statements(sql: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quotedBody = false;
  for (let index = 0; index < sql.length; index++) {
    if (sql.slice(index, index + 2) === '$$') {
      quotedBody = !quotedBody;
      index++;
    } else if (!quotedBody && sql[index] === ';') {
      result.push(sql.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (sql.slice(start).trim()) result.push(sql.slice(start).trim());
  return result;
}

const describeDatabase =
  process.env.RUN_MODULE_MIGRATION_INTEGRATION === '1' ? describe : describe.skip;

describeDatabase('Funktionale Modulmigration mit isolierten PostgreSQL-Fixtures', () => {
  const schema = `module_migration_test_${randomUUID().replaceAll('-', '')}`;
  let database: PrismaClient;
  const timestamp = new Date('2026-10-01T12:00:00.000Z');
  const untouchedTables = [
    'Plant',
    'SensorReading',
    'IrrigationEvent',
    'LightSchedule',
    'SetupState',
  ];

  beforeAll(async () => {
    database = new PrismaClient();
    await database.$connect();
    await database.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    await database.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."Node" ("id" TEXT PRIMARY KEY, "capabilities" TEXT[], "lastSeenAt" TIMESTAMPTZ NOT NULL)`,
    );
    await database.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."Device" ("id" TEXT PRIMARY KEY, "type" TEXT NOT NULL, "name" TEXT NOT NULL, "enabled" BOOLEAN NOT NULL, "metadata" JSONB NOT NULL)`,
    );
    await database.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."AutomationRule" ("id" TEXT PRIMARY KEY, "module" TEXT NOT NULL, "action" JSONB NOT NULL, "condition" JSONB NOT NULL, "enabled" BOOLEAN NOT NULL, "cooldownSeconds" INTEGER NOT NULL, "updatedAt" TIMESTAMPTZ NOT NULL)`,
    );
    await database.$executeRawUnsafe(
      `CREATE TABLE "${schema}"."AuditEvent" ("id" TEXT PRIMARY KEY, "module" TEXT NOT NULL, "details" JSONB NOT NULL, "timestamp" TIMESTAMPTZ NOT NULL)`,
    );
    for (const table of untouchedTables) {
      await database.$executeRawUnsafe(
        `CREATE TABLE "${schema}"."${table}" ("id" TEXT PRIMARY KEY, "state" JSONB NOT NULL, "timestamp" TIMESTAMPTZ NOT NULL)`,
      );
      await database.$executeRawUnsafe(
        `INSERT INTO "${schema}"."${table}" VALUES ($1, $2::jsonb, $3)`,
        table === 'SetupState' ? 'installation' : 'preserved',
        JSON.stringify({ enabled: false, value: 148, timezone: 'Europe/Berlin' }),
        timestamp,
      );
    }
    for (const entry of fixtures) {
      const type = `${entry.legacy}.${entry.suffix}`;
      await database.$executeRawUnsafe(
        `INSERT INTO "${schema}"."Node" VALUES ($1, $2::text[], $3)`,
        entry.functional,
        [
          type,
          entry.legacy,
          `${entry.legacy}_custom`,
          'custom.module',
          `${entry.functional}.known`,
        ],
        timestamp,
      );
      await database.$executeRawUnsafe(
        `INSERT INTO "${schema}"."Device" VALUES ($1, $2, $3, false, $4::jsonb), ($5, $2, $6, true, $4::jsonb)`,
        `${entry.functional}-default`,
        type,
        type,
        JSON.stringify({ calibrationMlPerSecond: 12.75, label: entry.legacy }),
        `${entry.functional}-custom`,
        'Benutzername bleibt erhalten',
      );
      await database.$executeRawUnsafe(
        `INSERT INTO "${schema}"."AutomationRule" VALUES ($1, $2, $3::jsonb, $4::jsonb, false, 7200, $5)`,
        entry.functional,
        entry.legacy,
        JSON.stringify({ type: `${entry.legacy}.dispense`, amountMl: 175 }),
        JSON.stringify({ measurement: 'soil_moisture', operator: 'lt', threshold: 35 }),
        timestamp,
      );
      await database.$executeRawUnsafe(
        `INSERT INTO "${schema}"."AuditEvent" VALUES ($1, $2, $3::jsonb, $4)`,
        entry.functional,
        entry.legacy,
        JSON.stringify({
          module: entry.legacy,
          nested: [{ type: `${entry.legacy}.dispense.completed`, amountMl: 175 }, null, false, 148],
          unrelated: `${entry.legacy}_custom`,
          [entry.legacy]: 'JSON keys remain unchanged',
        }),
        timestamp,
      );
    }
  });

  afterAll(async () => {
    if (database) {
      await database.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await database.$disconnect();
    }
  });

  async function rows(table: string): Promise<Record<string, unknown>[]> {
    const records = await database.$queryRawUnsafe<Array<{ row: Record<string, unknown> }>>(
      `SELECT to_jsonb(record) AS row FROM "${schema}"."${table}" AS record ORDER BY "id"`,
    );
    return records.map((record) => record.row);
  }

  async function migrate() {
    // The transaction pins one connection; unqualified migration tables resolve
    // exclusively to these private fixtures, never to the live installation.
    await database.$transaction(async (transaction) => {
      await transaction.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      for (const statement of statements(migration)) {
        await transaction.$executeRawUnsafe(statement);
      }
    });
  }

  it('übersetzt Kennungen und erhält eigene Namen, Kalibrierung, Historie und Setup-Marker', async () => {
    const untouched = Object.fromEntries(
      await Promise.all(untouchedTables.map(async (table) => [table, await rows(table)])),
    );
    const beforeDevices = await rows('Device');
    const beforeRules = await rows('AutomationRule');
    const beforeAudits = await rows('AuditEvent');
    await migrate();
    for (const entry of fixtures) {
      const node = (await rows('Node')).find((row) => row.id === entry.functional);
      expect(node).toMatchObject({
        capabilities: [
          `${entry.functional}.${entry.suffix}`,
          entry.functional,
          `${entry.legacy}_custom`,
          'custom.module',
          `${entry.functional}.known`,
        ],
        lastSeenAt: '2026-10-01T12:00:00+00:00',
      });
      for (const kind of ['default', 'custom']) {
        const id = `${entry.functional}-${kind}`;
        const before = beforeDevices.find((row) => row.id === id);
        expect((await rows('Device')).find((row) => row.id === id)).toEqual({
          ...before,
          type: `${entry.functional}.${entry.suffix}`,
          name: kind === 'default' ? `${entry.functional}.${entry.suffix}` : before?.name,
        });
      }
      expect((await rows('AutomationRule')).find((row) => row.id === entry.functional)).toEqual({
        ...beforeRules.find((row) => row.id === entry.functional),
        module: entry.functional,
        action: { type: `${entry.functional}.dispense`, amountMl: 175 },
      });
      expect((await rows('AuditEvent')).find((row) => row.id === entry.functional)).toEqual({
        ...beforeAudits.find((row) => row.id === entry.functional),
        module: entry.functional,
        details: {
          module: entry.functional,
          nested: [
            { type: `${entry.functional}.dispense.completed`, amountMl: 175 },
            null,
            false,
            148,
          ],
          unrelated: `${entry.legacy}_custom`,
          [entry.legacy]: 'JSON keys remain unchanged',
        },
      });
    }
    for (const table of untouchedTables) expect(await rows(table)).toEqual(untouched[table]);
    const migrated = Object.fromEntries(
      await Promise.all(
        ['Node', 'Device', 'AutomationRule', 'AuditEvent'].map(async (table) => [
          table,
          await rows(table),
        ]),
      ),
    );
    await migrate();
    for (const [table, snapshot] of Object.entries(migrated)) {
      expect(await rows(table)).toEqual(snapshot);
    }
    for (const table of untouchedTables) expect(await rows(table)).toEqual(untouched[table]);
  });
});

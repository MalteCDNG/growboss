import { PrismaClient } from '@prisma/client';
import { Command, commandSchema, topics } from '@growboss/contracts';
import mqtt, { MqttClient } from 'mqtt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Uses a dedicated broker identity/key. Never reassigns or clears the seeded node.
const enabled = process.env.RUN_INTEGRATION === '1';
const nodeKey = process.env.INTEGRATION_NODE_KEY ?? 'GB-TEST';
const apiUrl = process.env.API_URL ?? 'http://localhost:3001';
const describeStack = enabled ? describe : describe.skip;

async function waitFor<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 10000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The integration condition did not become true before its deadline.');
}

describeStack(
  'real PostgreSQL + MQTT + REST integration',
  () => {
    let db: PrismaClient;
    let client: MqttClient;
    let nodeId: string;
    let plantId: string;
    let respond = true;
    const commands: Command[] = [];
    async function publish(topic: string, data: unknown): Promise<void> {
      await client.publishAsync(topic, JSON.stringify(data), { qos: 1, retain: false });
    }
    async function presence() {
      await publish(topics.status(nodeKey), {
        nodeId: nodeKey,
        firmwareVersion: 'integration-1.0',
        uptimeSeconds: 10,
        capabilities: [
          'irrigation.pump',
          'irrigation.moisture',
          'irrigation.water_level',
          'lighting.light',
        ],
      });
    }
    async function telemetry(soil = 55, tank = 80) {
      const timestamp = new Date().toISOString();
      await publish(topics.telemetry(nodeKey), {
        nodeId: nodeKey,
        timestamp,
        readings: [
          { deviceId: 'soil-01', measurement: 'soil_moisture', value: soil, unit: 'percent' },
          { deviceId: 'tank-01', measurement: 'water_level', value: tank, unit: 'percent' },
        ],
      });
      await waitFor(() =>
        db.sensorReading.findFirst({
          where: { nodeId, measurement: 'water_level', timestamp: new Date(timestamp) },
        }),
      );
      return timestamp;
    }
    beforeAll(async () => {
      db = new PrismaClient();
      await db.$connect();
      client = mqtt.connect(process.env.MQTT_URL ?? 'mqtt://localhost:1883', {
        username: process.env.MQTT_NODE_USERNAME ?? nodeKey,
        password:
          process.env.MQTT_NODE_PASSWORD ??
          process.env.TEST_NODE_PASSWORD ??
          process.env.MQTT_PASSWORD,
        protocolVersion: 5,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: 5000,
      });
      await new Promise<void>((resolve, reject) => {
        client.once('connect', () => resolve());
        client.once('error', reject);
      });
      await client.subscribeAsync(topics.commands(nodeKey), { qos: 1 });
      client.on('message', (_topic, payload) => {
        const command = commandSchema.parse(JSON.parse(payload.toString('utf8')));
        commands.push(command);
        if (!respond) return;
        const result =
          command.type === 'irrigation.dispense'
            ? {
                commandId: command.commandId,
                type: 'irrigation.dispense.completed',
                success: true,
                payload: {
                  requestedMl: command.payload.amountMl,
                  actualMl: command.payload.amountMl,
                },
              }
            : {
                commandId: command.commandId,
                type: 'lighting.set.completed',
                success: true,
                payload: command.payload,
              };
        void publish(topics.events(nodeKey), result);
      });
      await presence();
      const node = await waitFor(() =>
        db.node
          .findUnique({ where: { nodeKey }, include: { devices: true } })
          .then((value) => (value && value.devices.length >= 2 ? value : null)),
      );
      nodeId = node.id;
      if (await db.plant.findUnique({ where: { nodeId } }))
        throw new Error(
          `Integration node ${nodeKey} is already assigned. Use a dedicated test key.`,
        );
      for (const device of node.devices) {
        const response = await request(apiUrl)
          .patch(`/devices/${device.id}`)
          .send({ enabled: true });
        expect(response.status).toBe(200);
      }
      const created = await request(apiUrl)
        .post('/plants')
        .send({ name: 'Integration fixture', species: 'Tomato', profileKey: 'tomato', nodeId });
      expect(created.status).toBe(201);
      plantId = created.body.id as string;
      await telemetry();
    }, 30000);
    beforeEach(async () => {
      respond = true;
      commands.length = 0;
      await db.automationRule.deleteMany({ where: { plantId } });
      await db.irrigationEvent.deleteMany({ where: { plantId } });
      await db.sensorReading.deleteMany({ where: { nodeId } });
      await presence();
      await telemetry();
    });
    afterAll(async () => {
      if (client) await client.endAsync(true);
      if (db) {
        if (plantId) {
          await db.auditEvent.deleteMany({ where: { plantId } });
          await db.irrigationEvent.deleteMany({ where: { plantId } });
          await db.plant.delete({ where: { id: plantId } });
        }
        if (nodeId) {
          await db.auditEvent.deleteMany({ where: { nodeId } });
          await db.node.delete({ where: { id: nodeId } });
        }
        await db.$disconnect();
      }
    });
    it('persists MQTT telemetry with deduplication and exposes current/history values', async () => {
      const timestamp = await telemetry(47.3);
      const wire = {
        nodeId: nodeKey,
        timestamp,
        readings: [
          { deviceId: 'soil-01', measurement: 'soil_moisture', value: 47.3, unit: 'percent' },
          { deviceId: 'tank-01', measurement: 'water_level', value: 80, unit: 'percent' },
        ],
      };
      await publish(topics.telemetry(nodeKey), wire);
      const detail = await request(apiUrl).get(`/plants/${plantId}`);
      expect(detail.status).toBe(200);
      expect(
        detail.body.latestReadings.some(
          (r: { measurement: string; value: number }) =>
            r.measurement === 'soil_moisture' && r.value === 47.3,
        ),
      ).toBe(true);
      const history = await request(apiUrl)
        .get(`/plants/${plantId}/readings`)
        .query({ measurement: 'soil_moisture' });
      expect(history.status).toBe(200);
      expect(history.body.some((r: { timestamp: string }) => r.timestamp === timestamp)).toBe(true);
      expect(
        await db.sensorReading.count({
          where: { nodeId, timestamp: new Date(timestamp), measurement: 'soil_moisture' },
        }),
      ).toBe(1);
    });
    it('uses an actual TimescaleDB hypertable and reports it in health', async () => {
      const rows = await db.$queryRaw<
        { hypertable_name: string }[]
      >`SELECT hypertable_name FROM timescaledb_information.hypertables WHERE hypertable_name = 'SensorReading'`;
      expect(rows).toHaveLength(1);
      const health = await request(apiUrl).get('/health');
      expect(health.status).toBe(200);
      expect(health.body.timescale).toBe('enabled');
    });
    it('dispatches bounded commands and stores an idempotent node result', async () => {
      const response = await request(apiUrl)
        .post(`/plants/${plantId}/irrigate`)
        .send({ amountMl: 150 });
      expect(response.status).toBe(202);
      const event = await waitFor(() =>
        db.irrigationEvent
          .findUnique({ where: { id: response.body.id as string } })
          .then((value) => (value?.status === 'COMPLETED' ? value : null)),
      );
      expect(event.actualMl).toBe(150);
      const command = commands.find((value) => value.commandId === event.commandId);
      expect(command?.type).toBe('irrigation.dispense');
      if (command?.type !== 'irrigation.dispense') throw new Error('Missing irrigation command.');
      expect(command.payload.maxDurationSeconds).toBeGreaterThan(0);
      expect(command.payload.maxDurationSeconds).toBeLessThanOrEqual(45);
      await publish(topics.events(nodeKey), {
        commandId: event.commandId,
        type: 'irrigation.dispense.completed',
        success: true,
        payload: { requestedMl: 150, actualMl: 149 },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (await db.irrigationEvent.findUniqueOrThrow({ where: { id: event.id } })).actualMl,
      ).toBe(150);
      expect(
        await db.auditEvent.count({
          where: { commandId: event.commandId, event: 'action.confirmed' },
        }),
      ).toBe(1);
    });
    it('serializes concurrent irrigation reservations and enforces cooldown', async () => {
      respond = false;
      const responses = await Promise.all([
        request(apiUrl).post(`/plants/${plantId}/irrigate`).send({ amountMl: 50 }),
        request(apiUrl).post(`/plants/${plantId}/irrigate`).send({ amountMl: 50 }),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([202, 409]);
      expect(await db.irrigationEvent.count({ where: { plantId } })).toBe(1);
      const event = await db.irrigationEvent.findFirstOrThrow({ where: { plantId } });
      await publish(topics.events(nodeKey), {
        commandId: event.commandId,
        type: 'irrigation.dispense.completed',
        success: true,
        payload: { requestedMl: 50, actualMl: 50 },
      });
      await waitFor(() =>
        db.irrigationEvent
          .findUnique({ where: { id: event.id } })
          .then((value) => (value?.status === 'COMPLETED' ? value : null)),
      );
      const cooldown = await request(apiUrl)
        .post(`/plants/${plantId}/irrigate`)
        .send({ amountMl: 50 });
      expect(cooldown.status).toBe(409);
      expect(cooldown.body.error.code).toBe('COOLDOWN_ACTIVE');
    });
    it('blocks empty tanks, disabled pumps, stale presence and daily reservations', async () => {
      await telemetry(55, 0);
      const empty = await request(apiUrl)
        .post(`/plants/${plantId}/irrigate`)
        .send({ amountMl: 50 });
      expect(empty.body.error.code).toBe('TANK_EMPTY');
      await telemetry();
      const pump = await db.device.findFirstOrThrow({ where: { nodeId, type: 'irrigation.pump' } });
      await db.device.update({ where: { id: pump.id }, data: { enabled: false } });
      const disabled = await request(apiUrl)
        .post(`/plants/${plantId}/irrigate`)
        .send({ amountMl: 50 });
      expect(disabled.body.error.code).toBe('DEVICE_DISABLED');
      await db.device.update({ where: { id: pump.id }, data: { enabled: true } });
      await db.node.update({
        where: { id: nodeId },
        data: { lastSeenAt: new Date(Date.now() - 3600000) },
      });
      const offline = await request(apiUrl)
        .post(`/plants/${plantId}/irrigate`)
        .send({ amountMl: 50 });
      expect(offline.body.error.code).toBe('NODE_OFFLINE');
      await presence();
      await waitFor(() =>
        db.node
          .findUnique({ where: { id: nodeId } })
          .then((node) =>
            node?.lastSeenAt && Date.now() - node.lastSeenAt.getTime() < 5000 ? node : null,
          ),
      );
      await db.irrigationEvent.create({
        data: {
          plantId,
          nodeId,
          commandId: '00000000-0000-4000-8000-000000000999',
          requestedMl: 990,
          source: 'MANUAL',
          status: 'TIMED_OUT',
          startedAt: new Date(Date.now() - 4 * 3600000),
          maxDurationSeconds: 45,
          expiresAt: new Date(Date.now() - 3 * 3600000),
        },
      });
      const limited = await request(apiUrl)
        .post(`/plants/${plantId}/irrigate`)
        .send({ amountMl: 50 });
      expect(limited.body.error.code).toBe('IRRIGATION_LIMIT_EXCEEDED');
    });
    it('runs moisture automation and records its audit trail', async () => {
      const rule = await request(apiUrl)
        .post(`/plants/${plantId}/automation-rules`)
        .send({
          module: 'irrigation',
          name: 'Low moisture',
          enabled: true,
          condition: { measurement: 'soil_moisture', operator: 'lt', threshold: 40 },
          action: { type: 'irrigation.dispense', amountMl: 80 },
          cooldownSeconds: 10800,
        });
      expect(rule.status).toBe(201);
      await telemetry(30);
      const event = await waitFor(() =>
        db.irrigationEvent.findFirst({
          where: { plantId, source: 'AUTOMATION', status: 'COMPLETED' },
        }),
      );
      expect(event.requestedMl).toBe(80);
      expect(
        await db.auditEvent.count({
          where: { plantId, ruleId: rule.body.id as string, event: 'rule.triggered' },
        }),
      ).toBe(1);
      await telemetry(30);
      expect(await db.irrigationEvent.count({ where: { plantId } })).toBe(1);
    });
    it('confirms a bounded light command and validates timezones', async () => {
      const invalid = await request(apiUrl).put(`/plants/${plantId}/light-schedule`).send({
        enabled: true,
        startTime: '06:00',
        endTime: '22:00',
        brightnessPercent: 80,
        timezone: 'invalid/timezone',
      });
      expect(invalid.status).toBe(400);
      const light = await request(apiUrl)
        .put(`/plants/${plantId}/light`)
        .send({ on: true, brightnessPercent: 75 });
      expect(light.status).toBe(202);
      const state = await waitFor(() =>
        db.lightState
          .findUnique({ where: { nodeId } })
          .then((value) => (value?.confirmedAt ? value : null)),
      );
      expect(state.on).toBe(true);
      expect(state.brightnessPercent).toBe(75);
    });
  },
  30000,
);

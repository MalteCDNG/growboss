import { expect, test } from '@playwright/test';
import mqtt from 'mqtt';
import { commandSchema, nodeSchema, plantSchema, topics, type Node } from '@growboss/contracts';

// These existing-garden regressions use a completed setup fixture. Keep the
// installation's real first-run marker untouched; onboarding has separate tests.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/onboarding', async (route) => {
    await route.fulfill({ json: { completed: true, completedAt: '2026-10-01T13:00:00.000Z' } });
  });
});

/** Real broker → API → database → Next UI. Run against the Docker stack. */
test('Telemetrie wird live angezeigt und Bewässerung vom Fake-ESP32 bestätigt', async ({
  page,
  request,
}) => {
  const apiUrl = process.env.API_URL ?? 'http://localhost:3001';
  const nodeKey = process.env.INTEGRATION_NODE_KEY ?? 'GB-TEST';
  const client = await mqtt.connectAsync(process.env.MQTT_URL ?? 'mqtt://localhost:1883', {
    username: process.env.MQTT_NODE_USERNAME ?? nodeKey,
    password: process.env.TEST_NODE_PASSWORD ?? process.env.MQTT_NODE_PASSWORD ?? 'change-me-node',
    clientId: `growboss-e2e-${Date.now()}`,
  });
  let plantId: string | undefined;
  let node: Node | undefined;
  try {
    await client.subscribeAsync(topics.commands(nodeKey), { qos: 1 });
    client.on('message', (topic, payload) => {
      if (topic !== topics.commands(nodeKey)) return;
      const parsed = commandSchema.safeParse(JSON.parse(payload.toString()));
      if (!parsed.success || parsed.data.type !== 'irrigation.dispense') return;
      const command = parsed.data;
      void client.publishAsync(
        topics.events(nodeKey),
        JSON.stringify({
          commandId: command.commandId,
          type: 'irrigation.dispense.completed',
          success: true,
          payload: {
            requestedMl: command.payload.amountMl,
            actualMl: command.payload.amountMl - 2,
          },
        }),
        { qos: 1 },
      );
    });
    await client.publishAsync(
      topics.status(nodeKey),
      JSON.stringify({
        nodeId: nodeKey,
        firmwareVersion: 'e2e-1.0.0',
        uptimeSeconds: 1,
        capabilities: [
          'irrigation.pump',
          'irrigation.moisture',
          'irrigation.water_level',
          'climate.temperature',
        ],
      }),
      { qos: 1 },
    );
    await expect
      .poll(async () => {
        const response = await request.get(`${apiUrl}/nodes`);
        const values = nodeSchema.array().parse(await response.json());
        node = values.find((value) => value.nodeKey === nodeKey);
        return node?.devices.some((device) => device.type === 'irrigation.pump');
      })
      .toBe(true);
    const pump = node!.devices.find((device) => device.type === 'irrigation.pump')!;
    const commissioned = await request.patch(`${apiUrl}/devices/${pump.id}`, {
      data: { enabled: true, calibrationMlPerSecond: 5 },
    });
    expect(commissioned.ok()).toBe(true);
    const created = await request.post(`${apiUrl}/plants`, {
      data: {
        name: `E2E Tomate ${Date.now()}`,
        species: 'Tomate',
        profileKey: 'tomato',
        nodeId: node!.id,
      },
    });
    expect(created.ok()).toBe(true);
    const plant = plantSchema.parse(await created.json());
    plantId = plant.id;
    await page.goto(`/plants/${plant.id}`);
    await expect(page.getByRole('heading', { name: plant.name, exact: true })).toBeVisible();
    await client.publishAsync(
      topics.telemetry(nodeKey),
      JSON.stringify({
        nodeId: nodeKey,
        timestamp: new Date().toISOString(),
        readings: [
          { deviceId: 'soil-e2e', measurement: 'soil_moisture', value: 47.3, unit: 'percent' },
          { deviceId: 'tank-e2e', measurement: 'water_level', value: 82, unit: 'percent' },
          { deviceId: 'temperature-e2e', measurement: 'temperature', value: 23.4, unit: 'celsius' },
        ],
      }),
      { qos: 1 },
    );
    await expect(page.getByText('47,3 %', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: /Bodenfeuchte: Verlauf/ })).toBeVisible();
    const saved = await request.get(
      `${apiUrl}/plants/${plant.id}/readings?measurement=soil_moisture`,
    );
    expect(await saved.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ value: 47.3 })]),
    );
    await page.getByRole('button', { name: 'Bewässerung öffnen' }).click();
    await page.getByLabel('Wassermenge (ml)').fill('150');
    await page.getByRole('button', { name: 'Bewässern', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('150 ml');
    await page.getByRole('button', { name: 'Jetzt bewässern' }).click();
    await expect(page.getByText(/Bewässerung abgeschlossen: 148 ml bestätigt/)).toBeVisible();
    const history = await request.get(`${apiUrl}/plants/${plant.id}/irrigation-events`);
    expect(await history.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'COMPLETED', actualMl: 148, requestedMl: 150 }),
      ]),
    );
    await client.publishAsync(
      topics.status(nodeKey),
      JSON.stringify({
        nodeId: nodeKey,
        firmwareVersion: 'e2e-1.0.0',
        uptimeSeconds: 2,
        capabilities: ['irrigation.pump'],
        status: 'OFFLINE',
      }),
      { qos: 1 },
    );
    await expect(page.getByRole('button', { name: 'Bewässern', exact: true })).toBeDisabled();
    await expect(page.getByText('Node offline: Die Bewässerung ist gesperrt.')).toBeVisible();
  } finally {
    if (plantId) await request.delete(`${apiUrl}/plants/${plantId}`);
    await client.endAsync();
  }
});

test('Navigation und mobile Pflanzenübersicht funktionieren', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Mein Garten' })).toBeVisible();
  await page.getByRole('button', { name: 'Navigation öffnen' }).click();
  await page.getByRole('link', { name: 'Nodes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Verbundene Nodes' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

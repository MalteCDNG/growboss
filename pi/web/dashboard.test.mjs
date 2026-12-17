import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { plant, settings } from '../../apps/web/tests/fixtures.ts';

test('precompressed files match their uncompressed sources', async () => {
  for (const file of ['app.js', 'app.css']) {
    assert.deepEqual(
      gunzipSync(await readFile('dist/' + file + '.gz')),
      await readFile('dist/' + file),
    );
  }
});

test('Pi dashboard on LAN HTTP with a simulated API', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce', locale: 'de-DE' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const origin = 'http://growboss.test';
  const timestamp = new Date().toISOString();
  const api = new Map([
    ['/onboarding', { completed: false, completedAt: null }],
    ['/health', { status: 'degraded', database: 'up', mqtt: 'disconnected', timestamp,
      uptimeSeconds: 3660, rssBytes: 5242880 }],
    ['/plants', [plant]],
    ['/settings', settings],
    ['/nodes', []],
    ['/plants/' + plant.id, plant],
    ['/plants/' + plant.id + '/readings', plant.latestReadings],
    ['/plants/' + plant.id + '/irrigation-events', []],
    ['/node-setup', {
      boards: [{ id: 'esp32', name: 'ESP32' }],
      builder: { available: true, message: null },
      hotspot: { available: false, active: false, ssid: null, address: null, message: null },
      mqtt: { hostSuggestion: '192.168.50.1', port: 1883 },
    }],
  ]);
  let provision;
  // Intercept all requests, including the firmware wizard. No broker or hardware is used.
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === origin) {
      if (req.resourceType() === 'document') return route.fulfill({ path: 'dist/index.html' });
      if (['/app.js', '/app.css', '/plants/tomato.webp'].includes(path))
        return route.fulfill({ path: 'dist' + path });
      if (path === '/api/events')
        return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n\n' });
      if (path === '/api/onboarding/complete' && req.method() === 'POST') {
        api.set('/onboarding', { completed: true, completedAt: timestamp });
        return route.fulfill({ json: api.get('/onboarding') });
      }
      if (path === '/api/nodes/provision' && req.method() === 'POST') {
        provision = req.postDataJSON();
        return route.fulfill({ status: 503, json: { error: { code: 'FIRMWARE_BUILDER_UNAVAILABLE' } } });
      }
      if (path.startsWith('/api/') && api.has(path.slice(4)) && req.method() === 'GET')
        return route.fulfill({ json: api.get(path.slice(4)) });
    }
    errors.push(req.method() + ' ' + url.href);
    return route.abort();
  });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor();
  await page.goto(origin);
  await heading('Einrichtung');
  assert.equal(page.url(), origin + '/onboarding');
  for (const name of ['Einrichtung starten', 'Später verbinden', 'Weiter ohne Pflanze',
    'Weiter ohne Geräte', 'Licht später einrichten', 'Einrichtung abschließen']) await click(name);

  await heading('Mein Garten');
  assert.equal(page.url(), origin + '/');
  const img = page.getByRole('img', { name: /Tomatenpflanze/ });
  await img.evaluate((el) => el.decode());
  await page.getByRole('link', { name: plant.name + ' öffnen' }).click();
  await heading(plant.name);
  assert.equal(page.url(), origin + '/plants/' + plant.id);
  await page.getByRole('img', { name: /Bodenfeuchte: Verlauf/ }).waitFor();
  await page.reload();
  await heading(plant.name);
  await page.goBack();
  await heading('Mein Garten');
  await page.getByRole('link', { name: 'Pflanzen', exact: true }).click();
  await heading('Deine Pflanzen');
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await heading('Pflanzenprofile');
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByText('5 MiB', { exact: true }).waitFor();
  await page.getByText('1 Std. 1 Min.', { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await click('Navigation öffnen');
  await page.getByRole('link', { name: 'Nodes', exact: true }).click();
  await heading('Verbundene Nodes');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.equal(await page.evaluate(() => window.isSecureContext), false);
  await page.getByRole('button', { name: 'Node hinzufügen', exact: true }).first().click();
  await page.getByLabel('Node-Name').fill('Test');
  await click('Weiter');
  await page.getByLabel('WLAN-Name (SSID)').fill('Test');
  await click('Weiter');
  await click('Firmware erstellen');
  await page.getByText('Firmware-Erstellung ist auf diesem Server nicht verfügbar.').first().waitFor();
  assert.match(provision.requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(errors, []);
});

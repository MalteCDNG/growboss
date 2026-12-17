import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright-core';

test('Rust controller, SQLite and the static dashboard', { timeout: 30000 }, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'growboss-web-'));
  const child = spawn(resolve(process.env.CONTROLLER || '../target/debug/growboss-pi'), [], {
    cwd: temp,
    env: { GROWBOSS_BIND: '127.0.0.1:0', GROWBOSS_WEB: resolve('dist') },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.kill()) await once(child, 'exit');
    await rm(temp, { recursive: true, force: true });
  });
  const origin = await new Promise((ok, fail) => {
    let output = '';
    child.on('error', fail);
    child.on('exit', () => fail(new Error(output)));
    child.stderr.on('data', (data) => {
      output += data;
      const match = output.match(/Growboss Pi (http:\/\/127\.0\.0\.1:\d+)\n/);
      if (match) ok(match[1]);
    });
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce', locale: 'de-DE' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (!r.ok() && r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor();
  await page.goto(origin);
  await heading('Einrichtung');
  for (const action of ['Einrichtung starten', 'Später verbinden', 'Weiter ohne Pflanze',
    'Weiter ohne Geräte', 'Licht später einrichten', 'Einrichtung abschließen']) await click(action);
  await heading('Mein Garten');
  await page.getByRole('link', {name: 'Pflanzen', exact: true}).click();
  await click('Pflanze anlegen');
  await page.getByLabel('Name', {exact:true}).fill('Testtomate');
  await page.getByLabel('Pflanzenart', {exact:true}).fill('Tomate');
  await click('Speichern');
  await page.getByRole('link', {name: 'Testtomate öffnen'}).click();
  await heading('Testtomate');
  await page.reload();
  await heading('Testtomate');
  await page.goto(origin + '/settings');
  await page.getByText('Arbeitsspeicher (RSS)', {exact:true}).waitFor();
  assert.equal((await (await fetch(origin + '/api/plants')).json())[0].name, 'Testtomate');
  assert.equal((await fetch(origin + '/app.js')).headers.get('content-encoding'), 'gzip');
  assert.deepEqual(errors, []);
});

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { collectContainers, createMonitorServer } from './server.mjs';

const labels = (service, project = 'growboss') => ({
  'com.docker.compose.project': project,
  'com.docker.compose.service': service,
});
const id = 'a'.repeat(64);
const listed = { Id: id, Created: 1, Labels: labels('growboss-api') };
const time = Date.parse('2026-10-01T12:00:00Z');
const details = {
  Id: id,
  RestartCount: 2,
  Config: { Env: ['PRIVATE_FIXTURE=never-return-this'], Labels: listed.Labels },
  State: {
    Status: 'running',
    Running: true,
    StartedAt: '2026-10-01T11:00:00Z',
    Health: { Status: 'healthy', Log: ['private fixture log'] },
  },
};

async function fixture(handler, check) {
  const temporaryRoot = process.platform === 'darwin' ? '/private/tmp' : tmpdir();
  const directory = await mkdtemp(join(temporaryRoot, 'gb-monitor-'));
  const socketPath = join(directory, 'docker.sock');
  const calls = [];
  const docker = createServer((req, res) => {
    calls.push([req.method, req.url]);
    handler(req, res);
  });
  await new Promise((resolve, reject) => {
    docker.once('error', reject);
    docker.listen(socketPath, resolve);
  });
  try {
    await check({ socketPath, project: 'growboss', now: () => time }, calls);
  } finally {
    await new Promise((resolve) => docker.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}
const reply = (res, value, code = 200) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};

test('uses true last-start uptime, limits inspection to the project and never returns private data', async () => {
  await fixture(
    (req, res) => {
      if (req.url.startsWith('/containers/json?')) {
        const filter = JSON.parse(new URL(req.url, 'http://test').searchParams.get('filters'));
        assert.deepEqual(filter, { label: ['com.docker.compose.project=growboss'] });
        reply(res, [
          listed,
          { Id: 'b'.repeat(64), Labels: labels('growboss-db', 'foreign') },
          {
            ...listed,
            Id: 'c'.repeat(64),
            Labels: { ...listed.Labels, 'com.docker.compose.oneoff': 'True' },
          },
        ]);
      } else reply(res, details);
    },
    async (options, calls) => {
      const result = await collectContainers(options);
      const api = result.containers.find((item) => item.service === 'growboss-api');
      assert.equal(api.uptimeSeconds, 3600);
      assert.equal(api.startedAt, '2026-10-01T11:00:00.000Z');
      assert.equal(api.restartCount, 2);
      assert.equal(result.containers.length, 8);
      assert.ok(!JSON.stringify(result).includes('PRIVATE_FIXTURE'));
      assert.ok(!JSON.stringify(result).includes('private fixture'));
      assert.ok(calls.every(([method]) => method === 'GET'));
      assert.equal(
        calls.filter(([, path]) => /\/containers\/[a-f0-9]+\/json/.test(path)).length,
        1,
      );
      assert.equal(
        result.containers.find((item) => item.service === 'growboss-db').state,
        'missing',
      );
    },
  );
});

test('stopped and never-started containers do not show positive uptime', async () => {
  for (const State of [
    { ...details.State, Status: 'exited', Running: false },
    { Status: 'created', Running: false, StartedAt: '0001-01-01T00:00:00Z' },
  ]) {
    await fixture(
      (req, res) =>
        reply(res, req.url.startsWith('/containers/json?') ? [listed] : { ...details, State }),
      async (options) => {
        const result = await collectContainers(options);
        const api = result.containers.find((item) => item.service === 'growboss-api');
        assert.equal(api.uptimeSeconds, null);
        if (State.Status === 'created') assert.equal(api.startedAt, null);
      },
    );
  }
});

test('changed identities cannot cross the project boundary', async () => {
  await fixture(
    (req, res) =>
      reply(
        res,
        req.url.startsWith('/containers/json?')
          ? [listed]
          : { ...details, Config: { Labels: labels('growboss-api', 'foreign') } },
      ),
    async (options) => {
      await assert.rejects(() => collectContainers(options), /identity changed/);
    },
  );
});

test('HTTP interface blocks writes and arbitrary Docker paths; failures reveal no upstream secrets', async () => {
  await fixture(
    (_req, res) => reply(res, { private: 'PRIVATE_FIXTURE' }, 500),
    async (options, calls) => {
      const monitor = createMonitorServer(options);
      await new Promise((resolve) => monitor.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${monitor.address().port}`;
      try {
        assert.equal((await fetch(`${base}/containers`, { method: 'POST' })).status, 405);
        assert.equal((await fetch(`${base}/containers/${id}/json`)).status, 404);
        assert.equal((await fetch(`${base}/containers?path=/_ping`)).status, 404);
        assert.equal(calls.length, 0);
        const failure = await fetch(`${base}/containers`);
        assert.equal(failure.status, 503);
        assert.ok(!(await failure.text()).includes('PRIVATE_FIXTURE'));
        assert.equal((await fetch(`${base}/health`)).status, 503);
      } finally {
        await new Promise((resolve) => monitor.close(resolve));
      }
    },
  );
});

test('Docker connection with no response expires rather than blocking monitoring', async () => {
  await fixture(
    (_req, _res) => undefined,
    async (options) => {
      const started = Date.now();
      await assert.rejects(() => collectContainers(options), /deadline/);
      assert.ok(Date.now() - started < 4000);
    },
  );
});

test('oversized Docker responses are rejected and subsequent requests recover', async () => {
  let oversized = true;
  await fixture(
    (req, res) =>
      reply(
        res,
        oversized
          ? { private: 'x'.repeat(2 * 1024 * 1024) }
          : req.url.startsWith('/containers/json?')
            ? [listed]
            : details,
      ),
    async (options) => {
      await assert.rejects(() => collectContainers(options), /response too large/);
      oversized = false;
      assert.equal((await collectContainers(options)).available, true);
    },
  );
});

import { createServer, request } from 'node:http';
import { pathToFileURL, URLSearchParams } from 'node:url';

export const services = [
  'growboss-web',
  'growboss-api',
  'growboss-db',
  'growboss-mqtt',
  'growboss-firmware-builder',
  'growboss-prometheus',
  'growboss-grafana',
  'growboss-container-monitor',
  'growboss-simulator',
];
const states = new Set([
  'created',
  'running',
  'paused',
  'restarting',
  'removing',
  'exited',
  'dead',
]);
const healthStates = new Set(['starting', 'healthy', 'unhealthy']);

function docker(socketPath, path, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: 'GET' }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) req.destroy(new Error('Docker response too large.'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          const error = new Error('Docker status unavailable.');
          error.status = res.statusCode;
          reject(error);
        } else resolve(Buffer.concat(chunks).toString('utf8'));
      });
    });
    const deadline = setTimeout(() => req.destroy(new Error('Docker deadline expired.')), 2000);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', reject);
    req.end();
  });
}

function missing(service) {
  return {
    service,
    state: 'missing',
    health: 'none',
    startedAt: null,
    uptimeSeconds: null,
    restartCount: null,
  };
}

export async function collectContainers({
  socketPath = '/var/run/docker.sock',
  project = 'growboss',
  now = Date.now,
}) {
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project)) throw new Error('Invalid project.');
  const query = new URLSearchParams({
    all: 'true',
    filters: JSON.stringify({ label: [`com.docker.compose.project=${project}`] }),
  });
  const listed = JSON.parse(await docker(socketPath, `/containers/json?${query}`));
  if (!Array.isArray(listed) || listed.length > 64) throw new Error('Invalid container list.');
  const candidates = listed.filter(
    (item) =>
      /^[a-f0-9]{64}$/.test(item?.Id ?? '') &&
      item.Labels?.['com.docker.compose.project'] === project &&
      String(item.Labels?.['com.docker.compose.oneoff']).toLowerCase() !== 'true' &&
      services.includes(item.Labels?.['com.docker.compose.service']),
  );
  const timestamp = now();
  const containers = await Promise.all(
    services.map(async (service) => {
      const matching = candidates.filter(
        (item) => item.Labels['com.docker.compose.service'] === service,
      );
      if (!matching.length) return service === 'growboss-simulator' ? null : missing(service);
      // Prefer the current instance if Compose is in the middle of a replacement.
      matching.sort((a, b) => (b.Created ?? 0) - (a.Created ?? 0));
      let details;
      try {
        details = JSON.parse(await docker(socketPath, `/containers/${matching[0].Id}/json`));
      } catch (error) {
        if (error.status === 404) return missing(service);
        throw error;
      }
      if (
        details.Id !== matching[0].Id ||
        details.Config?.Labels?.['com.docker.compose.project'] !== project ||
        details.Config?.Labels?.['com.docker.compose.service'] !== service
      )
        throw new Error('Container identity changed.');
      const state = states.has(details.State?.Status) ? details.State.Status : 'unknown';
      const start = Date.parse(details.State?.StartedAt ?? '');
      const validStart =
        Number.isFinite(start) && start >= Date.UTC(2000, 0, 1) && start <= timestamp;
      return {
        service,
        state,
        health: healthStates.has(details.State?.Health?.Status)
          ? details.State.Health.Status
          : 'none',
        startedAt: validStart ? new Date(start).toISOString() : null,
        uptimeSeconds:
          state === 'running' && details.State?.Running === true && validStart
            ? Math.floor((timestamp - start) / 1000)
            : null,
        restartCount:
          Number.isSafeInteger(details.RestartCount) && details.RestartCount >= 0
            ? details.RestartCount
            : null,
      };
    }),
  );
  return {
    available: true,
    reason: null,
    checkedAt: new Date(timestamp).toISOString(),
    containers: containers.filter(Boolean),
  };
}

export function createMonitorServer(options = {}) {
  let cached;
  let pending;
  const send = (res, status, value) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(value));
  };
  return createServer(async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Nur lesende Abfragen erlaubt.' });
    if (req.url === '/health') {
      try {
        await docker(options.socketPath ?? '/var/run/docker.sock', '/_ping', 1024);
        send(res, 200, { status: 'ok' });
      } catch {
        send(res, 503, { status: 'unavailable' });
      }
      return;
    }
    if (req.url !== '/containers') return send(res, 404, { error: 'Nicht gefunden.' });
    try {
      if (!cached || Date.now() - Date.parse(cached.checkedAt) >= 5000) {
        pending ??= collectContainers(options).finally(() => {
          pending = undefined;
        });
        cached = await pending;
      }
      send(res, 200, cached);
    } catch {
      cached = undefined;
      send(res, 503, { error: 'Containerstatus nicht verfügbar.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createMonitorServer({
    socketPath: process.env.DOCKER_SOCKET ?? '/var/run/docker.sock',
    project: process.env.COMPOSE_PROJECT_NAME ?? 'growboss',
  });
  server.listen(3013, '0.0.0.0');
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => server.close(() => process.exit(0)));
}

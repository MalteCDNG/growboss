import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContainerMonitorService } from '../src/modules/monitoring/container-monitor.service';
import { ConfigService } from '../src/infrastructure/config.service';

function service(url?: string) {
  return new ContainerMonitorService({ value: { containerMonitorUrl: url } } as ConfigService);
}
function data() {
  return {
    available: true,
    reason: null,
    checkedAt: new Date().toISOString(),
    containers: [
      {
        service: 'growboss-api',
        state: 'running',
        health: 'healthy',
        startedAt: new Date(Date.now() - 3600000).toISOString(),
        uptimeSeconds: 3600,
        restartCount: 0,
      },
    ],
  };
}
afterEach(() => vi.unstubAllGlobals());
describe('Öffentliche Containerstatus-Grenze', () => {
  it('meldet fehlende Einrichtung ohne Netzwerkzugriff', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await service().status()).toMatchObject({
      available: false,
      reason: 'not_configured',
      containers: [],
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('liest nur den begrenzten Monitorstatus statt Dockerzugang offenzulegen', async () => {
    const response = data();
    const fetch = vi.fn(async (_url: URL) => Response.json(response));
    vi.stubGlobal('fetch', fetch);
    expect(await service('http://monitor:3013').status()).toEqual(response);
    expect(fetch.mock.calls[0]?.[0]).toEqual(new URL('http://monitor:3013/containers'));
  });
  it('zeigt bei Timeout oder Dockerfehler keine alten Laufzeiten und keine Secrets', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('PRIVATE_FIXTURE');
      }),
    );
    const result = await service('http://monitor:3013').status();
    expect(result).toMatchObject({ available: false, reason: 'unreachable', containers: [] });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_FIXTURE');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ private: 'PRIVATE_FIXTURE' }, { status: 503 })),
    );
    expect(await service('http://monitor:3013').status()).toMatchObject({
      available: false,
      containers: [],
    });
  });
  it('verwirft private Zusatzfelder, veraltete Daten, Duplikate und übergroße Antworten', async () => {
    const fresh = data();
    const invalid = [
      { ...fresh, Env: ['PRIVATE_FIXTURE'] },
      { ...fresh, checkedAt: new Date(Date.now() - 60000).toISOString() },
      { ...fresh, containers: [fresh.containers[0], fresh.containers[0]] },
    ];
    for (const value of invalid) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(value)),
      );
      expect(await service('http://monitor:3013').status()).toMatchObject({
        available: false,
        containers: [],
      });
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x'.repeat(65537))),
    );
    expect(await service('http://monitor:3013').status()).toMatchObject({
      available: false,
      containers: [],
    });
  });
});

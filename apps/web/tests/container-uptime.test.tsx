import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ContainerUptime } from '@/components/container-uptime';

afterEach(() => vi.unstubAllGlobals());
function view() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <ContainerUptime />
    </QueryClientProvider>,
  );
}
it('unterscheidet Healthfehler, fehlende Healthchecks und gestoppte Container ohne erfundene Laufzeit', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        available: true,
        reason: null,
        checkedAt: new Date().toISOString(),
        containers: [
          {
            service: 'growboss-api',
            state: 'running',
            health: 'unhealthy',
            startedAt: new Date().toISOString(),
            uptimeSeconds: 3660,
            restartCount: 2,
          },
          {
            service: 'growboss-simulator',
            state: 'running',
            health: 'none',
            startedAt: new Date().toISOString(),
            uptimeSeconds: 40,
            restartCount: 0,
          },
          {
            service: 'growboss-db',
            state: 'exited',
            health: 'none',
            startedAt: null,
            uptimeSeconds: null,
            restartCount: 0,
          },
        ],
      }),
    ),
  );
  view();
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Fehler')).toBeVisible();
  expect(within(table).getByText('Läuft')).toBeVisible();
  expect(within(table).getByText('Gestoppt')).toBeVisible();
  expect(within(table).getByText('1 Std. 1 Min.')).toBeVisible();
  expect(within(table).getByText('—')).toBeVisible();
  expect(screen.queryByText('System & MQTT')).not.toBeInTheDocument();
});
it('erlaubt erneuten Abruf bei fehlendem Monitor und zeigt danach echte Werte', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        available: false,
        reason: 'unreachable',
        checkedAt: new Date().toISOString(),
        containers: [],
      }),
    )
    .mockImplementation(async () =>
      Response.json({
        available: true,
        reason: null,
        checkedAt: new Date().toISOString(),
        containers: [
          {
            service: 'growboss-api',
            state: 'running',
            health: 'healthy',
            startedAt: new Date().toISOString(),
            uptimeSeconds: 42,
            restartCount: 0,
          },
        ],
      }),
    );
  vi.stubGlobal('fetch', fetch);
  view();
  expect(await screen.findByText('Container-Monitor derzeit nicht erreichbar.')).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Containerstatus aktualisieren' }));
  expect(await screen.findByText('42 Sek.')).toBeVisible();
  expect(screen.getByText('Gesund')).toBeVisible();
});

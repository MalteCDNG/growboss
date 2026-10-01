import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { PlantDetail } from '@/components/plant-detail';
import { plant, settings, event } from './fixtures';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('recharts', async (original) => ({
  ...(await original<typeof import('recharts')>()),
  ResponsiveContainer: () => null,
}));
afterEach(() => vi.unstubAllGlobals());
function view(offline = false, stalePending = false) {
  const fetch = vi.fn(async (path: string) => {
    if (path === '/api/settings') return Response.json(settings);
    if (path.includes('/irrigation-events'))
      return Response.json([{ ...event, status: 'COMPLETED', actualMl: 25 }]);
    if (path.includes('/readings?')) {
      const measurement = new URL(path, 'http://localhost').searchParams.get('measurement');
      return Response.json([{ ...plant.latestReadings[0], measurement }]);
    }
    return Response.json({
      ...plant,
      node: { ...plant.node, status: offline ? 'OFFLINE' : 'ONLINE' },
      lastIrrigation: stalePending ? event : null,
    });
  });
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <PlantDetail id={plant.id} />
    </QueryClientProvider>,
  );
  return fetch;
}
it('schaltet den zentralen Chart über Messwerte um und öffnet den Verlauf bei Bedarf', async () => {
  const fetch = view();
  const user = userEvent.setup();
  expect(await screen.findByRole('img', { name: /Bodenfeuchte: Verlauf/ })).toBeVisible();
  expect(screen.queryByLabelText('Wassermenge (ml)')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Temperatur:/ }));
  expect(await screen.findByRole('img', { name: /Temperatur: Verlauf/ })).toBeVisible();
  expect(screen.getByRole('button', { name: /^Temperatur:/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(fetch.mock.calls.some(([path]) => path.includes('measurement=temperature'))).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Verlauf öffnen' }));
  expect(await screen.findByText('Abgeschlossen · 25 ml bestätigt')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Bereich schließen' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
it('behält die Offline-Sperre im kompakten Bewässerungsdialog bei', async () => {
  const fetch = view(true);
  expect(await screen.findByText('Keine Live-Daten · letzter gespeicherter Stand.')).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Bewässerung öffnen' }));
  expect(await screen.findByRole('button', { name: /^Bewässern$/ })).toBeDisabled();
  expect(screen.getByText('Node offline: Die Bewässerung ist gesperrt.')).toBeVisible();
  expect(fetch.mock.calls.every(([path]) => !path.endsWith('/irrigate'))).toBe(true);
});
it('zeigt einen bereits abgeschlossenen Vorgang trotz älterer Pflanzendaten nicht als laufend', async () => {
  view(false, true);
  await screen.findByRole('img');
  expect(screen.queryByText(/Bewässerung läuft/)).not.toBeInTheDocument();
});

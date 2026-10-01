import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { IrrigationControl } from '@/components/irrigation';
import { event, node, plant, settings } from './fixtures';

function renderControl(value = plant) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <IrrigationControl plant={value} />
    </QueryClientProvider>,
  );
}
describe('Manuelle Bewässerung', () => {
  it('sendet erst nach Bestätigung und zeigt MQTT-bestätigte Menge', async () => {
    const user = userEvent.setup();
    let submitted = false;
    const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        submitted = true;
        return new Response(JSON.stringify(event), { status: 202 });
      }
      return new Response(
        JSON.stringify(
          path === '/api/settings'
            ? settings
            : submitted
              ? [
                  {
                    ...event,
                    status: 'COMPLETED',
                    actualMl: 148,
                    completedAt: '2026-10-01T13:23:00.000Z',
                  },
                ]
              : [],
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    renderControl();
    await screen.findByText('Profilgrenze: 250 ml pro Vorgang');
    await user.click(screen.getByRole('button', { name: 'Bewässern' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Jetzt bewässern' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1),
    );
    expect(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]?.body).toBe(
      JSON.stringify({ amountMl: 150 }),
    );
    expect(await screen.findByText(/Bewässerung abgeschlossen: 148 ml bestätigt/)).toBeVisible();
  });
  it('sperrt Bewässerung bei offline Node', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (path: string) =>
          new Response(JSON.stringify(path === '/api/settings' ? settings : [])),
      ),
    );
    renderControl({ ...plant, node: { ...node, status: 'OFFLINE' } });
    expect(screen.getByRole('button', { name: 'Bewässern' })).toBeDisabled();
    expect(screen.getByText('Node offline: Die Bewässerung ist gesperrt.')).toBeVisible();
  });
  it('verfolgt eine nachträglich gestartete Automation und sperrt parallele manuelle Befehle', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (path: string) =>
          new Response(JSON.stringify(path === '/api/settings' ? settings : [])),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <IrrigationControl plant={plant} />
      </QueryClientProvider>,
    );
    await screen.findByText('Profilgrenze: 250 ml pro Vorgang');
    await user.click(screen.getByRole('button', { name: 'Bewässern' }));
    act(() => {
      client.setQueryData(['irrigation', plant.id], [{ ...event, source: 'AUTOMATION' }]);
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Jetzt bewässern' })).toBeDisabled(),
    );
    expect(screen.queryByText(/Bewässerung abgeschlossen/)).not.toBeInTheDocument();
    act(() => {
      client.setQueryData(
        ['irrigation', plant.id],
        [{ ...event, source: 'AUTOMATION', status: 'COMPLETED', actualMl: 149 }],
      );
    });
    expect(await screen.findByText(/Bewässerung abgeschlossen: 149 ml bestätigt/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Jetzt bewässern' })).toBeEnabled();
  });
  it('übersetzt Tank-Fehler ohne eine erfolgreiche Ausführung zu behaupten', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? new Response(JSON.stringify({ error: { code: 'TANK_EMPTY', message: 'Tank empty' } }), {
              status: 409,
            })
          : new Response(JSON.stringify(path === '/api/settings' ? settings : [])),
      ),
    );
    renderControl();
    await user.click(screen.getByRole('button', { name: 'Bewässern' }));
    await user.click(screen.getByRole('button', { name: 'Jetzt bewässern' }));
    expect(
      await screen.findByText('Der Wassertank ist leer. Bitte zuerst auffüllen.'),
    ).toBeVisible();
    expect(screen.queryByText(/Bewässerung abgeschlossen/)).not.toBeInTheDocument();
  });
  it('prüft die Pflanzen-Profilgrenze vor der Anfrage', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (path: string) =>
          new Response(JSON.stringify(path === '/api/settings' ? settings : [])),
      ),
    );
    renderControl();
    await screen.findByText('Profilgrenze: 250 ml pro Vorgang');
    await user.clear(screen.getByLabelText('Wassermenge (ml)'));
    await user.type(screen.getByLabelText('Wassermenge (ml)'), '251');
    await user.click(screen.getByRole('button', { name: 'Bewässern' }));
    expect(
      screen.getByText('Bitte eine ganze Menge zwischen 1 und 250 ml eingeben.'),
    ).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

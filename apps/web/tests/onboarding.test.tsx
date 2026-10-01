import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '@/components/onboarding';
import { OnboardingPlant } from '@/components/onboarding-plant';
import { OnboardingDevices } from '@/components/onboarding-devices';
import { OnboardingLight } from '@/components/onboarding-light';
import { SettingsView } from '@/components/settings';
import type { Device, LightSchedule, Plant } from '@growboss/contracts';
import { node, plant, settings } from './fixtures';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation }));
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const pump: Device = {
  id: '00000000-0000-4000-8000-000000000011',
  nodeId: node.id,
  deviceKey: 'pump-1',
  name: 'Pumpe',
  category: 'ACTUATOR',
  type: 'irrigation.pump',
  enabled: true,
  metadata: { calibrationMlPerSecond: 7.25, untouched: 'keep' },
};
const lamp: Device = {
  ...pump,
  id: '00000000-0000-4000-8000-000000000012',
  deviceKey: 'light-1',
  name: 'Lampe',
  type: 'lighting.light',
  enabled: false,
  metadata: {},
};
const configured: Plant = { ...plant, node: { ...node, devices: [pump, lamp] } };
const schedule: LightSchedule = {
  id: '00000000-0000-4000-8000-000000000013',
  plantId: plant.id,
  enabled: true,
  startTime: '07:15',
  endTime: '21:45',
  brightnessPercent: 63,
  timezone: 'America/New_York',
};

function renderWithClient(
  component: React.ReactNode,
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchInterval: false },
      mutations: { retry: false },
    },
  }),
) {
  render(<QueryClientProvider client={client}>{component}</QueryClientProvider>);
  return client;
}
function fixtureFetch(
  overrides: { plants?: Plant[]; offline?: boolean; completionFails?: boolean } = {},
) {
  let fail = overrides.completionFails ?? false;
  return vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/onboarding/complete') {
      if (fail) {
        fail = false;
        return new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), { status: 500 });
      }
      return new Response(
        JSON.stringify({ completed: true, completedAt: '2026-10-01T13:21:00.000Z' }),
      );
    }
    const responses: Record<string, unknown> = {
      '/api/onboarding': { completed: false, completedAt: null },
      '/api/health': {
        status: overrides.offline ? 'degraded' : 'ok',
        database: 'up',
        mqtt: overrides.offline ? 'disconnected' : 'connected',
        timestamp: '2026-10-01T13:21:00.000Z',
      },
      '/api/settings': settings,
      '/api/nodes': overrides.offline
        ? []
        : [{ ...configured.node!, plant: { id: plant.id, name: plant.name } }],
      '/api/plants': overrides.plants ?? [configured],
      [`/api/plants/${plant.id}`]: configured,
      [`/api/plants/${plant.id}/light-schedule`]: schedule,
    };
    if (init?.method) throw new Error(`Unexpected mutation: ${init.method} ${path}`);
    return new Response(JSON.stringify(responses[path]));
  });
}
async function step(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name }));
}

describe('Einrichtung', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lässt die Einrichtung aus Einstellungen erneut öffnen, ohne den Abschluss zurückzusetzen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (path: string) =>
          new Response(
            JSON.stringify(
              path === '/api/container-status'
                ? {
                    available: false,
                    reason: 'not_configured',
                    checkedAt: new Date().toISOString(),
                    containers: [],
                  }
                : settings,
            ),
          ),
      ),
    );
    const view = renderWithClient(<SettingsView />);
    await screen.findByText('Sicherheitsgrenzen');
    expect(await screen.findByRole('link', { name: 'Einrichtung öffnen' })).toHaveAttribute(
      'href',
      '/onboarding',
    );
    cleanup();
    view.clear();
    const fetch = vi.fn(
      async (_path: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ completed: true, completedAt: '2026-10-01T13:21:00.000Z' })),
    );
    vi.stubGlobal('fetch', fetch);
    renderWithClient(<OnboardingWizard />);
    expect(await screen.findByText(/Einrichtung bereits abgeschlossen/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Einrichtung starten' })).toBeEnabled();
    expect(fetch.mock.calls.some(([path]) => path === '/api/onboarding')).toBe(true);
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET'),
    ).toHaveLength(0);
  });

  it('übernimmt vorhandene Konfiguration ohne Writes und aktualisiert den Abschlusscache vor Navigation', async () => {
    const user = userEvent.setup();
    const fetch = fixtureFetch();
    vi.stubGlobal('fetch', fetch);
    const client = renderWithClient(<OnboardingWizard />);
    await step(user, 'Einrichtung starten');
    await step(user, 'Weiter');
    await screen.findByDisplayValue('Tomate #1');
    await step(user, 'Übernehmen & weiter');
    expect(await screen.findByLabelText('Förderleistung Pumpe (ml/s)')).toHaveValue(7.25);
    expect(screen.getByRole('switch', { name: 'Pumpe freigeben' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Lampe freigeben' })).not.toBeChecked();
    await step(user, 'Speichern & weiter');
    expect(await screen.findByLabelText('Zeitzone')).toHaveValue('America/New_York');
    expect(screen.getByLabelText('Licht an')).toHaveValue('07:15');
    expect(screen.getByLabelText('Licht aus')).toHaveValue('21:45');
    expect(screen.getByLabelText('Helligkeit (%)')).toHaveValue(63);
    await step(user, 'Speichern & weiter');
    await screen.findByText('Deine gespeicherte Konfiguration');
    expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
    await step(user, 'Einrichtung abschließen');
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/'));
    expect(client.getQueryData(['onboarding'])).toEqual({
      completed: true,
      completedAt: '2026-10-01T13:21:00.000Z',
    });
    expect(fetch.mock.calls.filter(([, init]) => init?.method)).toEqual([
      ['/api/onboarding/complete', expect.objectContaining({ method: 'POST' })],
    ]);
  });

  it('erlaubt Einrichtung ohne Hardware und wiederholbaren Abschlussfehler', async () => {
    const user = userEvent.setup();
    const fetch = fixtureFetch({ plants: [], offline: true, completionFails: true });
    vi.stubGlobal('fetch', fetch);
    renderWithClient(<OnboardingWizard />);
    await step(user, 'Einrichtung starten');
    await step(user, 'Später verbinden');
    await screen.findByLabelText('Name');
    await step(user, 'Weiter ohne Pflanze');
    await step(user, 'Weiter ohne Geräte');
    await step(user, 'Licht später einrichten');
    await step(user, 'Einrichtung abschließen');
    expect(
      await screen.findByText('Im Controller ist ein Fehler aufgetreten. Bitte erneut versuchen.'),
    ).toBeVisible();
    expect(navigation.replace).not.toHaveBeenCalled();
    await step(user, 'Einrichtung abschließen');
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/'));
    expect(
      fetch.mock.calls.filter(([path, init]) => path === '/api/plants' && init?.method === 'POST'),
    ).toHaveLength(0);
  });

  it('findet nach verlorener Create-Antwort die bereits gespeicherte Pflanze statt sie doppelt anzulegen', async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    let created: Plant | null = null;
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/plants' && init?.method === 'POST') {
        created = { ...plant, ...JSON.parse(init.body as string), node: null, nodeId: null };
        throw new Error('response lost');
      }
      return new Response(
        JSON.stringify(
          path === '/api/settings'
            ? settings
            : path === '/api/nodes'
              ? []
              : created
                ? [created]
                : [],
        ),
      );
    });
    vi.stubGlobal('fetch', fetch);
    renderWithClient(<OnboardingPlant selected={null} onDone={done} onBack={vi.fn()} />);
    await user.type(await screen.findByLabelText('Name'), 'Basilikum');
    await user.type(screen.getByLabelText('Pflanzenart'), 'Ocimum basilicum');
    await step(user, 'Speichern & weiter');
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ name: 'Basilikum' })),
    );
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('speichert bei Fehlern nur verbleibende Geräteänderungen und schließt nicht vorzeitig ab', async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    let firstLampSave = true;
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        if (path.endsWith(lamp.id) && firstLampSave) {
          firstLampSave = false;
          return new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), {
            status: 500,
          });
        }
        return new Response(
          JSON.stringify({
            ...(path.endsWith(pump.id) ? pump : lamp),
            ...JSON.parse(init.body as string),
          }),
        );
      }
      return new Response(JSON.stringify(path === '/api/settings' ? settings : [configured.node]));
    });
    vi.stubGlobal('fetch', fetch);
    renderWithClient(<OnboardingDevices plant={configured} onDone={done} onBack={vi.fn()} />);
    await user.click(await screen.findByRole('switch', { name: 'Pumpe freigeben' }));
    await user.click(screen.getByRole('switch', { name: 'Lampe freigeben' }));
    await step(user, 'Speichern & weiter');
    await screen.findByText('Im Controller ist ein Fehler aufgetreten. Bitte erneut versuchen.');
    expect(done).not.toHaveBeenCalled();
    await step(user, 'Speichern & weiter');
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(
      fetch.mock.calls.filter(([path, init]) => path.endsWith(pump.id) && init?.method === 'PATCH'),
    ).toHaveLength(1);
    expect(fetch.mock.calls.filter(([path]) => path === '/api/onboarding/complete')).toHaveLength(
      0,
    );
  });

  it('bestätigt geänderte aktive Lichtpläne ausdrücklich vor dem Schreiben', async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    const fetch = vi.fn(
      async (_path: string, init?: RequestInit) =>
        new Response(
          JSON.stringify(
            init?.method ? { ...schedule, ...JSON.parse(init.body as string) } : schedule,
          ),
        ),
    );
    vi.stubGlobal('fetch', fetch);
    renderWithClient(<OnboardingLight plant={configured} onDone={done} onBack={vi.fn()} />);
    await user.clear(await screen.findByLabelText('Helligkeit (%)'));
    await user.type(screen.getByLabelText('Helligkeit (%)'), '71');
    await step(user, 'Speichern & weiter');
    expect(screen.getByRole('dialog')).toHaveTextContent('sofort schalten');
    expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
    await step(user, 'Plan anwenden');
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(
      JSON.parse(fetch.mock.calls.find(([, init]) => init?.method)?.[1]?.body as string),
    ).toEqual({
      enabled: true,
      startTime: '07:15',
      endTime: '21:45',
      brightnessPercent: 71,
      timezone: 'America/New_York',
    });
  });
});

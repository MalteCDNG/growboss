import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from '@/components/dashboard';
import type { Plant } from '@growboss/contracts';
import { node, plant, settings } from './fixtures';

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
function renderDashboard() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Dashboard />
    </QueryClientProvider>,
  );
}
function mockPlants(plants: Plant[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (path: string) =>
        new Response(
          JSON.stringify(
            path === '/api/plants'
              ? plants
              : { ...settings, safety: { sensorFreshnessSeconds: 60 } },
          ),
        ),
    ),
  );
}
describe('Dashboard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-10-01T13:21:30.000Z').getTime());
  });
  it('zeigt gespeicherte Telemetrie und Node-Status', async () => {
    mockPlants([
      {
        ...plant,
        lightState: {
          on: true,
          brightnessPercent: 80,
          updatedAt: '2026-10-01T13:21:00.000Z',
          confirmedAt: '2026-10-01T13:21:00.000Z',
        },
      },
    ]);
    renderDashboard();
    expect(await screen.findByText('Tomate #1')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Mein Garten', level: 1 })).toBeVisible();
    expect(screen.getByText('47,3 %')).toBeVisible();
    expect(screen.getByText('Online')).toBeVisible();
    expect(screen.getByText('An · 80 %')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Tomate #1 öffnen' })).toHaveAttribute(
      'href',
      `/plants/${plant.id}`,
    );
    expect(screen.queryByText(/Veraltet/)).not.toBeInTheDocument();
    expect(screen.queryByText('Verlauf')).not.toBeInTheDocument();
  });
  it('markiert offline Nodes und deren gespeicherte Werte', async () => {
    mockPlants([
      {
        ...plant,
        node: { ...node, status: 'OFFLINE' },
        lightState: {
          on: true,
          brightnessPercent: 80,
          updatedAt: '2026-10-01T13:21:00.000Z',
          confirmedAt: '2026-10-01T13:21:00.000Z',
        },
      },
    ]);
    renderDashboard();
    expect(await screen.findByText('Offline')).toBeVisible();
    expect(screen.getAllByText(/Letzte Messung/)[0]).toBeVisible();
    expect(screen.getByText('Unbekannt')).toBeVisible();
    expect(screen.queryByText('An · 80 %')).not.toBeInTheDocument();
    expect(screen.getByText('47,3 %')).toBeVisible();
  });
  it('kennzeichnet alte Einzelwerte trotz Online-Node und ausstehende Lichtbestätigung', async () => {
    mockPlants([
      {
        ...plant,
        latestReadings: [
          { ...plant.latestReadings[0], timestamp: '2026-10-01T13:19:00.000Z' },
          {
            ...plant.latestReadings[0],
            id: '00000000-0000-4000-8000-000000000007',
            measurement: 'temperature',
            value: 23.3,
            unit: 'celsius',
          },
        ],
        lightState: {
          on: true,
          brightnessPercent: 80,
          updatedAt: '2026-10-01T13:21:00.000Z',
          confirmedAt: null,
        },
      },
    ]);
    renderDashboard();
    expect(await screen.findByText('Online')).toBeVisible();
    expect(screen.getByText(/Veraltet ·/)).toBeVisible();
    expect(screen.getByText('23,3 °C')).toBeVisible();
    expect(screen.getByText('Unbestätigt')).toBeVisible();
    expect(screen.queryByText('An · 80 %')).not.toBeInTheDocument();
  });
  it('zeigt bei Verbindungsfehler einen Fehler statt erfundener Pflanzen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    renderDashboard();
    expect(
      await screen.findByText('Der Growboss-Controller ist derzeit nicht erreichbar.'),
    ).toBeVisible();
    expect(screen.queryByText('Tomate #1')).not.toBeInTheDocument();
  });
});

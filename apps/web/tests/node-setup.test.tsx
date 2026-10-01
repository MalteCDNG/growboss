import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultNodeHardware,
  type FirmwareBuild,
  type Node,
  type NodeProvisionRequest,
  type NodeSetup,
} from '@growboss/contracts';
import { NodeSetupButton, NodeSetupWizard } from '@/components/node-setup';
import { node } from './fixtures';

const setup: NodeSetup = {
  boards: [
    { id: 'esp32', name: 'ESP32 DevKit / WROOM' },
    { id: 'esp32c3', name: 'ESP32-C3' },
    { id: 'esp32s3', name: 'ESP32-S3' },
  ],
  builder: { available: true, message: null },
  hotspot: {
    available: false,
    active: false,
    ssid: null,
    address: null,
    message: 'Auf macOS ist kein Raspberry-Pi-Hotspot verfügbar.',
  },
  mqtt: { hostSuggestion: '192.168.1.50', port: 1883 },
};
const prepared: Node = {
  ...node,
  displayName: 'Basilikum-Node',
  status: 'UNKNOWN',
  firmwareVersion: null,
  lastSeenAt: null,
  board: 'esp32',
  hardware: defaultNodeHardware('esp32', true),
};
const build: FirmwareBuild = {
  id: '00000000-0000-4000-8000-000000000099',
  nodeId: node.id,
  board: 'esp32',
  status: 'READY',
  createdAt: '2026-10-01T13:21:00.000Z',
  finishedAt: '2026-10-01T13:22:00.000Z',
  errorMessage: null,
  downloadUrl: '/firmware-builds/00000000-0000-4000-8000-000000000099/download',
};
const clients: QueryClient[] = [];
const response = (value: unknown) => new Response(JSON.stringify(value));
function renderWizard(component: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchInterval: false },
      mutations: { retry: false },
    },
  });
  clients.push(client);
  render(<QueryClientProvider client={client}>{component}</QueryClientProvider>);
  return client;
}
async function networkStep(user: ReturnType<typeof userEvent.setup>) {
  const name = await screen.findByLabelText('Node-Name');
  if (!(name as HTMLInputElement).value) {
    await user.click(name);
    await user.paste('Basilikum-Node');
  }
  await user.click(screen.getByRole('button', { name: 'Weiter' }));
  await user.click(screen.getByLabelText('WLAN-Name (SSID)'));
  await user.paste('Mein WLAN');
  await user.click(screen.getByLabelText('WLAN-Passwort'));
  await user.paste('private-wifi-secret');
}
function mockServer(options: { config?: NodeSetup; lostResponse?: boolean; existing?: Node } = {}) {
  let lost = options.lostResponse ?? false;
  const requests: NodeProvisionRequest[] = [];
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/node-setup') return response(options.config ?? setup);
    if (init?.method === 'POST' && path.includes('/nodes/')) {
      const request = JSON.parse(init.body as string) as NodeProvisionRequest;
      requests.push(request);
      if (lost) {
        lost = false;
        throw new Error('response lost');
      }
      return response({
        node: {
          ...(options.existing ?? prepared),
          displayName: request.displayName,
          board: request.board,
          hardware: request.hardware,
        },
        build: {
          ...build,
          board: request.board,
          status: 'QUEUED',
          finishedAt: null,
          downloadUrl: null,
        },
      });
    }
    if (path === `/api/firmware-builds/${build.id}`) return response(build);
    if (path === '/api/nodes') return response([options.existing ?? prepared]);
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, requests };
}

describe('Node- und Firmware-Assistent', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    for (const client of clients.splice(0)) client.clear();
  });

  it('validiert WLAN und passt Board-Pins an, bevor Firmware angefordert werden kann', async () => {
    const user = userEvent.setup();
    const { requests } = mockServer();
    renderWizard(<NodeSetupWizard onClose={vi.fn()} />);
    expect(await screen.findByRole('combobox', { name: 'Board' })).toHaveTextContent(
      'ESP32 DevKit / WROOM',
    );
    await user.click(screen.getByRole('combobox', { name: 'Board' }));
    await user.click(screen.getByRole('option', { name: 'ESP32-C3' }));
    await networkStep(user);
    expect(screen.getByRole('radio', { name: 'Raspberry-Pi-Hotspot' })).toBeDisabled();
    expect(screen.getByText(/Auf macOS/)).toBeVisible();
    await user.clear(screen.getByLabelText('WLAN-Passwort'));
    await user.type(screen.getByLabelText('WLAN-Passwort'), 'short');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.getByRole('alert')).toHaveTextContent('WLAN-Name, Passwort');
    expect(requests).toHaveLength(0);
    await user.clear(screen.getByLabelText('WLAN-Passwort'));
    await user.paste('private-wifi-secret');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    for (const [name, pin] of [
      ['Bodenfeuchte', '0'],
      ['Tankfüllstand', '1'],
      ['Pumpe', '6'],
      ['Licht', '7'],
    ]) {
      expect(screen.getByRole('combobox', { name: `GPIO ${name}` })).toHaveTextContent(pin);
    }
    expect(requests).toHaveLength(0);
  }, 10_000);

  it('wiederholt eine verlorene Antwort mit derselben Request-ID und entfernt WLAN-Secrets aus Caches', async () => {
    const user = userEvent.setup();
    const selected = vi.fn();
    const close = vi.fn();
    const { fetch, requests } = mockServer({ lostResponse: true });
    const client = renderWizard(<NodeSetupWizard onClose={close} onSelected={selected} />);
    await networkStep(user);
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('button', { name: 'Firmware erstellen' }));
    expect(await screen.findByLabelText('WLAN-Passwort erneut eingeben')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Erneut anfordern' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Passwort für die Wiederholung');
    expect(requests).toHaveLength(1);
    await user.click(screen.getByLabelText('WLAN-Passwort erneut eingeben'));
    await user.paste('private-wifi-secret');
    await user.click(screen.getByRole('button', { name: 'Erneut anfordern' }));
    expect(await screen.findByRole('link', { name: 'Firmware-ZIP herunterladen' })).toHaveAttribute(
      'href',
      `/api${build.downloadUrl}`,
    );
    expect(requests).toHaveLength(2);
    expect(requests[0].requestId).toBe(requests[1].requestId);
    expect(requests[1].hardware).toEqual(defaultNodeHardware('esp32', true));
    expect(client.getQueryData<Node[]>(['nodes'])).toHaveLength(1);
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain('private-wifi-secret');
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(screen.queryByLabelText('WLAN-Passwort erneut eingeben')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Später verbinden' })).toBeEnabled();
    act(() =>
      client.setQueryData(['nodes'], [{ ...prepared, status: 'ONLINE', firmwareVersion: '2.0.0' }]),
    );
    await user.click(await screen.findByRole('button', { name: 'Node verwenden' }));
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ status: 'ONLINE' }));
    expect(close).toHaveBeenCalledOnce();
    expect(
      fetch.mock.calls.filter(
        ([, init]) => init?.method && !String(init.body).includes('requestId'),
      ),
    ).toHaveLength(0);
  });

  it('zeigt fehlenden Builder und lässt vorhandenes WLAN unabhängig vom nicht verfügbaren Hotspot konfigurieren', async () => {
    const user = userEvent.setup();
    const { requests } = mockServer({
      config: {
        ...setup,
        builder: { available: false, message: 'Builder wurde nicht eingerichtet.' },
      },
    });
    renderWizard(<NodeSetupWizard onClose={vi.fn()} />);
    expect(await screen.findByText('Builder wurde nicht eingerichtet.')).toBeVisible();
    await networkStep(user);
    expect(screen.getByRole('radio', { name: 'Vorhandenes WLAN' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.getByRole('button', { name: 'Firmware erstellen' })).toBeDisabled();
    expect(requests).toHaveLength(0);
  });

  it('blockiert doppelte aktive Pins und erlaubt reine Netzwerk-Firmware ohne Gerätefreigabe', async () => {
    const user = userEvent.setup();
    const { fetch, requests } = mockServer();
    renderWizard(<NodeSetupWizard onClose={vi.fn()} />);
    await networkStep(user);
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('combobox', { name: 'GPIO Tankfüllstand' }));
    await user.click(screen.getByRole('option', { name: '34' }));
    await user.click(screen.getByRole('button', { name: 'Firmware erstellen' }));
    expect(screen.getByRole('alert')).toHaveTextContent('GPIO muss zum Board passen');
    expect(requests).toHaveLength(0);
    for (const name of ['Bodenfeuchte einbauen', 'Tankfüllstand einbauen', 'Licht einbauen']) {
      await user.click(screen.getByRole('switch', { name }));
    }
    expect(screen.getByRole('switch', { name: 'Pumpe einbauen' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Pumpe einbauen' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Firmware erstellen' }));
    await screen.findByRole('link', { name: 'Firmware-ZIP herunterladen' });
    expect(Object.values(requests[0].hardware!).every((device) => !device.enabled)).toBe(true);
    expect(
      fetch.mock.calls.some(([path]) => path.includes('/devices/') || path.includes('/irrigate')),
    ).toBe(false);
  });

  it('verwirft WLAN-Zugangsdaten beim Schließen und Wiederöffnen', async () => {
    const user = userEvent.setup();
    const { requests } = mockServer();
    renderWizard(<NodeSetupButton />);
    await user.click(screen.getByRole('button', { name: 'Node hinzufügen' }));
    await networkStep(user);
    await user.click(screen.getByRole('button', { name: 'Assistent schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Node hinzufügen' }));
    await user.type(await screen.findByLabelText('Node-Name'), 'Neu');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.getByLabelText('WLAN-Passwort')).toHaveValue('');
    expect(screen.getByLabelText('WLAN-Name (SSID)')).toHaveValue('');
    expect(requests).toHaveLength(0);
  });

  it('übernimmt vorhandene Kalibrierung und baut für dieselbe Node-UUID neu', async () => {
    const user = userEvent.setup();
    const hardware = defaultNodeHardware('esp32s3', false);
    hardware.pump.flowMlPerSecond = 7.25;
    hardware.soil.dryRaw = 2860;
    const existing: Node = { ...node, board: 'esp32s3', hardware };
    const { fetch, requests } = mockServer({ existing });
    renderWizard(<NodeSetupWizard existingNode={existing} onClose={vi.fn()} />);
    await networkStep(user);
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.getByRole('switch', { name: 'Bodenfeuchte einbauen' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Firmware erstellen' }));
    await screen.findByRole('link', { name: 'Firmware-ZIP herunterladen' });
    expect(requests[0].hardware).toEqual(hardware);
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([path]) => path),
    ).toEqual([`/api/nodes/${node.id}/firmware`]);
  });

  it('startet den Hotspot ausdrücklich und übergibt dessen Geheimnis nicht an den Firmware-Request', async () => {
    const user = userEvent.setup();
    const hotspot = { ...setup.hotspot, available: true, message: null };
    const active = { ...hotspot, active: true, ssid: 'Growboss', address: '10.42.0.1' };
    const requests: NodeProvisionRequest[] = [];
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/node-setup') return response({ ...setup, hotspot });
      if (path === '/api/hotspot' && init?.method === 'POST') return response(active);
      if (path === '/api/nodes/provision') {
        requests.push(JSON.parse(init!.body as string));
        return response({ node: prepared, build });
      }
      if (path === '/api/nodes') return response([prepared]);
      if (path === `/api/firmware-builds/${build.id}`) return response(build);
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const client = renderWizard(<NodeSetupWizard onClose={vi.fn()} />);
    await user.type(await screen.findByLabelText('Node-Name'), 'Hotspot-Node');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('radio', { name: 'Raspberry-Pi-Hotspot' }));
    await user.type(screen.getByLabelText('Hotspot-Name'), 'Growboss');
    await user.type(screen.getByLabelText('Hotspot-Passwort'), 'private-hotspot-secret');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Hotspot zuerst starten');
    await user.click(screen.getByRole('button', { name: 'Hotspot starten' }));
    expect(await screen.findByText('Hotspot aktiv · Growboss · 10.42.0.1')).toBeVisible();
    expect(screen.queryByLabelText('Hotspot-Passwort')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('MQTT-IP / Hostname')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('button', { name: 'Firmware erstellen' }));
    await screen.findByRole('link', { name: 'Firmware-ZIP herunterladen' });
    expect(requests[0].network).toEqual({ mode: 'hotspot' });
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain('private-hotspot-secret');
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  });
});

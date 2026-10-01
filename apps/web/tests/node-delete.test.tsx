import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Nodes } from '@/components/nodes';
import { NodeDeleteButton } from '@/components/node-delete';
import type { Node } from '@growboss/contracts';
import { node, plant } from './fixtures';

const unassigned: Node = {
  ...node,
  status: 'UNKNOWN',
  firmwareVersion: null,
  lastSeenAt: null,
  plant: null,
};
const clients: QueryClient[] = [];
function renderWithClient(component: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(<QueryClientProvider client={client}>{component}</QueryClientProvider>);
  return client;
}
const conflict = (code: string, status = 409) =>
  new Response(JSON.stringify({ error: { code } }), { status });

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

describe('Node löschen', () => {
  it('löscht erst nach Bestätigung, entfernt eigene Firmwarecaches und aktualisiert betroffene Ressourcen', async () => {
    const user = userEvent.setup();
    let removed = false;
    const fetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/nodes/${node.id}` && init?.method === 'DELETE') {
        removed = true;
        return new Response(null, { status: 204 });
      }
      if (path === '/api/nodes') return new Response(JSON.stringify(removed ? [] : [unassigned]));
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const client = renderWithClient(<Nodes />);
    client.setQueryData(['node-build', node.id], { id: 'own-build', nodeId: node.id });
    client.setQueryData(['firmware-build', 'own-build'], { nodeId: node.id });
    client.setQueryData(['firmware-build', 'other-build'], { nodeId: 'other-node' });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await user.click(await screen.findByRole('button', { name: 'Node löschen' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('MQTT-Zugang wird widerrufen');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Messwerte und Verlauf bleiben gespeichert',
    );
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Node löschen' }));
    await user.click(screen.getByRole('button', { name: 'Node endgültig löschen' }));
    expect(await screen.findByText('Noch kein Node entdeckt')).toBeVisible();
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toEqual([
      [`/api/nodes/${node.id}`, expect.objectContaining({ method: 'DELETE' })],
    ]);
    expect(client.getQueryData(['node-build', node.id])).toBeUndefined();
    expect(client.getQueryData(['firmware-build', 'own-build'])).toBeUndefined();
    expect(client.getQueryData(['firmware-build', 'other-build'])).toEqual({
      nodeId: 'other-node',
    });
    for (const key of ['nodes', 'plants', 'node-setup']) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
    }
  });

  it('sperrt zugeordnete Nodes und erklärt, welche Zuordnung zuerst aufzuheben ist', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    renderWithClient(
      <NodeDeleteButton node={{ ...unassigned, plant: { id: plant.id, name: plant.name } }} />,
    );
    const remove = screen.getByRole('button', { name: 'Node löschen' });
    expect(remove).toBeDisabled();
    await user.hover(remove.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Zuordnung zu Tomate #1 unter „Pflanze bearbeiten“ aufheben',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('zeigt Konflikt- und Verfügbarkeitsfehler im Dialog ohne automatische Wiederholung', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const fetch = vi.fn(async (_path: string, init?: RequestInit) => {
      if (init?.method !== 'DELETE') throw new Error('Unexpected request');
      attempts += 1;
      return attempts === 1 ? conflict('COMMAND_PENDING') : conflict('API_UNAVAILABLE', 503);
    });
    vi.stubGlobal('fetch', fetch);
    renderWithClient(<NodeDeleteButton node={unassigned} />);
    await user.click(screen.getByRole('button', { name: 'Node löschen' }));
    await user.click(screen.getByRole('button', { name: 'Node endgültig löschen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'wartet bereits auf die Bestätigung',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Node endgültig löschen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Controller ist derzeit nicht erreichbar',
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('kann nach einer verlorenen Antwort einen inzwischen entfernten Node gefahrlos erneut bestätigen', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const fetch = vi.fn(async (_path: string, init?: RequestInit) => {
      expect(init?.method).toBe('DELETE');
      attempts += 1;
      if (attempts === 1) throw new Error('response lost');
      return conflict('NODE_NOT_FOUND', 404);
    });
    vi.stubGlobal('fetch', fetch);
    const client = renderWithClient(<NodeDeleteButton node={unassigned} />);
    client.setQueryData(['nodes'], [unassigned]);
    await user.click(screen.getByRole('button', { name: 'Node löschen' }));
    await user.click(screen.getByRole('button', { name: 'Node endgültig löschen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Controller ist derzeit nicht erreichbar',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Node endgültig löschen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(client.getQueryData(['nodes'])).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

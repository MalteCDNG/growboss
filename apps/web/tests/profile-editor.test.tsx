import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileEditor } from '@/components/profile-editor';
import { settings } from './fixtures';

afterEach(() => vi.unstubAllGlobals());
function view() {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProfileEditor profiles={settings.profiles} onClose={onClose} />
    </QueryClientProvider>,
  );
  return onClose;
}
it('übernimmt die Vorlage, erstellt einen eigenen Schlüssel und speichert vor dem Schließen', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    Response.json(JSON.parse(init?.body as string)),
  );
  vi.stubGlobal('fetch', fetch);
  const close = view();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/Profilname/), 'Basilikum');
  expect(screen.getByLabelText(/Profilschlüssel/)).toHaveValue('basilikum');
  expect(screen.getByLabelText(/Maximal pro Vorgang/)).toHaveValue(250);
  await user.click(screen.getByRole('button', { name: 'Profil anlegen' }));
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledWith('/api/profiles', expect.objectContaining({ method: 'POST' }));
  const saved = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
  expect(saved).toMatchObject({
    key: 'basilikum',
    name: 'Basilikum',
    irrigation: settings.profiles[0]!.irrigation,
  });
});
it('verhindert widersprüchliche Grenzen und lässt fehlgeschlagene Speicherung erneut versuchen', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('Verbindung unterbrochen'))
    .mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const close = view();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/Profilname/), 'Basilikum');
  await user.clear(screen.getByLabelText(/Bodenfeuchte min/));
  await user.type(screen.getByLabelText(/Bodenfeuchte min/), '90');
  await user.click(screen.getByRole('button', { name: 'Profil anlegen' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Bitte die Werte prüfen');
  expect(fetch).not.toHaveBeenCalled();
  await user.clear(screen.getByLabelText(/Bodenfeuchte min/));
  await user.type(screen.getByLabelText(/Bodenfeuchte min/), '40');
  await user.click(screen.getByRole('button', { name: 'Profil anlegen' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('nicht erreichbar');
  expect(close).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Profil anlegen' }));
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileEditor } from '@/components/profile-editor';
import { settings } from './fixtures';
import type { Profile } from '@growboss/contracts';

afterEach(() => vi.unstubAllGlobals());
function view(profile?: Profile) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProfileEditor profiles={settings.profiles} profile={profile} onClose={onClose} />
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
it('lädt bestehende Werte und speichert eine Namensänderung mit unverändertem Schlüssel per PUT', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    Response.json(JSON.parse(init?.body as string)),
  );
  vi.stubGlobal('fetch', fetch);
  const original = settings.profiles[0]!;
  const close = view(original);
  const user = userEvent.setup();
  expect(screen.getByLabelText(/Profilschlüssel/)).toBeDisabled();
  expect(screen.queryByLabelText('Vorlage')).not.toBeInTheDocument();
  expect(screen.getByLabelText(/Bodenfeuchte min/)).toHaveValue(
    original.irrigation.moisture.targetMin,
  );
  await user.clear(screen.getByLabelText(/Profilname/));
  await user.type(screen.getByLabelText(/Profilname/), 'Tomate angepasst');
  expect(screen.getByLabelText(/Profilschlüssel/)).toHaveValue(original.key);
  await user.click(screen.getByRole('button', { name: 'Änderungen speichern' }));
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledWith(
    `/api/profiles/${original.key}`,
    expect.objectContaining({ method: 'PUT' }),
  );
  const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
  expect(body).toMatchObject({ name: 'Tomate angepasst', irrigation: original.irrigation });
  expect(body).not.toHaveProperty('key');
  expect(body).not.toHaveProperty('canDelete');
});
it('erhält fehlende optionale Module beim Bearbeiten', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const original = {
    key: 'basilikum',
    name: 'Basilikum',
    irrigation: settings.profiles[0]!.irrigation,
  };
  const close = view(original);
  expect(screen.queryByLabelText('Licht an')).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Temperatur min/)).not.toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Änderungen speichern' }));
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
  expect(body).not.toHaveProperty('lighting');
  expect(body).not.toHaveProperty('climate');
});
it('verwirft Änderungen beim Abbrechen ohne Schreibzugriff', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const close = view(settings.profiles[0]!);
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText(/Profilname/));
  await user.type(screen.getByLabelText(/Profilname/), 'Verwerfen');
  await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
  expect(close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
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

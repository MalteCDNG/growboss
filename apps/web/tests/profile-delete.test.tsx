import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileDelete } from '@/components/profile-delete';
import { settings } from './fixtures';

afterEach(() => vi.unstubAllGlobals());
function view(canDelete = true) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProfileDelete
        profile={{ ...settings.profiles[0]!, key: 'basilikum', name: 'Basilikum', canDelete }}
      />
    </QueryClientProvider>,
  );
}
it('löscht erst nach Bestätigung und erlaubt Abbrechen ohne Request', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  view();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Profil Basilikum löschen' }));
  expect(fetch).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
  expect(fetch).not.toHaveBeenCalled();
  await user.click(await screen.findByRole('button', { name: 'Profil Basilikum löschen' }));
  await user.click(screen.getByRole('button', { name: 'Profil löschen' }));
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      '/api/profiles/basilikum',
      expect.objectContaining({ method: 'DELETE' }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
it('zeigt die Zuordnungssperre und bietet keine Löschaktion für Standardprofile', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ error: { code: 'PROFILE_IN_USE', message: 'used' } }, { status: 409 }),
    ),
  );
  view();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Profil Basilikum löschen' }));
  await user.click(screen.getByRole('button', { name: 'Profil löschen' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('noch von einer Pflanze');
  expect(screen.getByRole('button', { name: 'Profil löschen' })).toBeEnabled();
});
it('kennzeichnet geschützte Standardprofile', () => {
  view(false);
  expect(screen.getByText('Standardprofil')).toBeVisible();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

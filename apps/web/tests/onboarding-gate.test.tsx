import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnboardingGate } from '@/components/onboarding-gate';

const navigation = vi.hoisted(() => ({
  path: '/',
  router: { replace: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigation.path,
  useRouter: () => navigation.router,
}));

const completed = { completed: true, completedAt: '2026-10-01T13:21:00.000Z' };
const incomplete = { completed: false, completedAt: null };
const response = (body: typeof completed | typeof incomplete) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function createClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
}

function content(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <OnboardingGate>Zielinhalt</OnboardingGate>
    </QueryClientProvider>
  );
}

describe('OnboardingGate', () => {
  beforeEach(() => {
    navigation.path = '/';
    navigation.router.replace.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('verbirgt die Zielseite bis zur Prüfung und leitet eine neue Installation zum Wizard', async () => {
    navigation.path = '/plants/00000000-0000-4000-8000-000000000001';
    let resolveRequest!: (value: Response) => void;
    const request = new Promise<Response>((resolve) => {
      resolveRequest = resolve;
    });
    const fetchMock = vi.fn(() => request);
    vi.stubGlobal('fetch', fetchMock);
    render(content(createClient()));

    expect(screen.queryByText('Zielinhalt')).not.toBeInTheDocument();
    expect(navigation.router.replace).not.toHaveBeenCalled();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    resolveRequest(response(incomplete));

    await waitFor(() => expect(navigation.router.replace).toHaveBeenCalledWith('/onboarding'));
    expect(screen.queryByText('Zielinhalt')).not.toBeInTheDocument();
  });

  it('zeigt die Zielseite bei bereits abgeschlossener Einrichtung', async () => {
    const fetchMock = vi.fn(async () => response(completed));
    vi.stubGlobal('fetch', fetchMock);
    render(content(createClient()));

    expect(await screen.findByText('Zielinhalt')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith('/api/onboarding', expect.any(Object));
    expect(navigation.router.replace).not.toHaveBeenCalled();
  });

  it('zeigt Verbindungsfehler ohne Redirect und erlaubt einen gezielten erneuten Abruf', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response(completed));
    vi.stubGlobal('fetch', fetchMock);
    render(content(createClient()));

    expect(
      await screen.findByText('Der Growboss-Controller ist derzeit nicht erreichbar.'),
    ).toBeVisible();
    expect(screen.queryByText('Zielinhalt')).not.toBeInTheDocument();
    expect(navigation.router.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Erneut laden' }));

    expect(await screen.findByText('Zielinhalt')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(navigation.router.replace).not.toHaveBeenCalled();
  });

  it('lässt die Wizardroute auch mit unvollständigem Marker direkt öffnen', () => {
    navigation.path = '/onboarding';
    const client = createClient();
    client.setQueryData(['onboarding'], incomplete);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(content(client));

    expect(screen.getByText('Zielinhalt')).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(navigation.router.replace).not.toHaveBeenCalled();
  });

  it('verhindert nach dem Abschluss im Querycache eine Redirectschleife bei der Navigation', async () => {
    navigation.path = '/onboarding';
    const client = createClient();
    client.setQueryData(['onboarding'], incomplete);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const view = render(content(client));

    act(() => {
      client.setQueryData(['onboarding'], completed);
    });
    navigation.path = '/';
    view.rerender(content(client));

    expect(await screen.findByText('Zielinhalt')).toBeVisible();
    expect(navigation.router.replace).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

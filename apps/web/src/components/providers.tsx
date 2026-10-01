'use client';

import { useEffect, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AppRouterCacheProvider } from '@mui/material-nextjs/v15-appRouter';
import { createTheme, CssBaseline, ThemeProvider } from '@mui/material';

function LiveUpdates() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const source = new EventSource('/api/events');
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handle = (message: MessageEvent<string>) => {
      let event: unknown;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (
        !event ||
        typeof event !== 'object' ||
        !('type' in event) ||
        typeof event.type !== 'string'
      )
        return;
      const type = event.type;
      const families = type.startsWith('profile.')
        ? ['settings']
        : type === 'telemetry'
          ? ['plants', 'plant', 'readings']
          : ['node.status', 'node.updated', 'node.deleted'].includes(type)
            ? ['nodes', 'plants', 'plant']
            : type.startsWith('irrigation.')
              ? ['plants', 'plant', 'irrigation']
              : type === 'light.schedule.updated'
                ? ['plant', 'plants', 'light-schedule']
                : type.startsWith('light.')
                  ? ['plant', 'plants']
                  : type.startsWith('automation.') || type.startsWith('rule.')
                    ? ['automation']
                    : type.startsWith('plant.')
                      ? ['plant', 'plants', 'nodes']
                      : [];
      if (!families.length) return; // Heartbeats do not fetch application data.
      for (const family of families) pending.add(family);
      if (timer) return;
      // Batch a status + telemetry burst without starving continuous streams.
      timer = setTimeout(() => {
        const batch = new Set(pending);
        pending.clear();
        timer = undefined;
        void queryClient.invalidateQueries({
          predicate: (query) => batch.has(String(query.queryKey[0])),
        });
      }, 300);
    };
    source.onmessage = handle;
    source.onopen = () => {
      void queryClient.invalidateQueries({ type: 'active' });
    };
    return () => {
      source.close();
      if (timer) clearTimeout(timer);
    };
  }, [queryClient]);
  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 10_000, retry: 1, refetchInterval: 30_000 } },
      }),
  );
  const theme = useMemo(
    () =>
      createTheme({
        palette: {
          primary: { main: '#0c4c36', light: '#3c765c', dark: '#083d2b' },
          secondary: { main: '#657955' },
          background: { default: '#ffffff', paper: '#ffffff' },
          text: { primary: '#182720', secondary: '#65736a' },
          success: { main: '#3b7b5b' },
          warning: { main: '#aa7124' },
          error: { main: '#bf4b48' },
          divider: '#e2e9e3',
        },
        typography: {
          fontFamily: 'Arial, Helvetica, sans-serif',
          h4: { fontWeight: 700, fontSize: '1.9rem', letterSpacing: '-.06rem' },
          h5: { fontWeight: 700 },
          h6: { fontWeight: 700, fontSize: '1rem' },
          button: { textTransform: 'none', fontWeight: 600 },
          body2: { lineHeight: 1.6 },
        },
        shape: { borderRadius: 6 },
        components: {
          MuiCssBaseline: {
            styleOverrides: {
              'a:not(.MuiButtonBase-root)': { color: '#0c4c36' },
            },
          },
          MuiButton: {
            defaultProps: { disableElevation: true },
            styleOverrides: { root: { borderRadius: 6, padding: '8px 14px', minHeight: 44 } },
          },
          MuiCard: {
            defaultProps: { elevation: 0 },
            styleOverrides: { root: { border: '1px solid #e2e9e3' } },
          },
          MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
          MuiIconButton: { styleOverrides: { root: { minWidth: 44, minHeight: 44 } } },
          MuiTextField: { defaultProps: { size: 'small', fullWidth: true } },
          MuiTypography: { styleOverrides: { root: { overflowWrap: 'anywhere' } } },
          MuiChip: { styleOverrides: { root: { fontWeight: 600 } } },
        },
      }),
    [],
  );
  return (
    <AppRouterCacheProvider>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <QueryClientProvider client={client}>
          <LiveUpdates />
          {children}
        </QueryClientProvider>
      </ThemeProvider>
    </AppRouterCacheProvider>
  );
}

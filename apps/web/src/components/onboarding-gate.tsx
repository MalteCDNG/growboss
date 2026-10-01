'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Box } from '@mui/material';
import type { OnboardingState } from '@growboss/contracts';
import { api } from '@/lib/api';
import { QueryState } from './common';

export function OnboardingGate({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const state = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api<OnboardingState>('/onboarding'),
    enabled: path !== '/onboarding',
    retry: false,
    staleTime: Infinity,
    refetchInterval: false,
  });
  useEffect(() => {
    if (path !== '/onboarding' && state.data?.completed === false) router.replace('/onboarding');
  }, [path, router, state.data?.completed]);

  if (path === '/onboarding' || state.data?.completed === true) return children;
  return (
    <Box sx={{ maxWidth: 720, mx: 'auto' }}>
      <QueryState
        loading={state.isPending || (!state.isError && state.data?.completed === false)}
        error={state.error}
        retry={() => {
          void state.refetch();
        }}
      />
    </Box>
  );
}

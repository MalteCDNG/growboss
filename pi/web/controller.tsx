import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, Stack, Typography } from '@mui/material';
import type { Health } from '@growboss/contracts';
import { api, dateTime } from '@/lib/api';
import { QueryState } from '@/components/common';

function duration(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) return `${days} T. ${hours} Std.`;
  if (hours) return `${hours} Std. ${minutes} Min.`;
  return minutes ? `${minutes} Min.` : `${seconds} Sek.`;
}

export function ContainerUptime() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<Health>('/health'),
    refetchInterval: 10_000,
    retry: false,
  });
  const state = health.data;
  return (
    <Card>
      <CardContent>
        <Typography variant="h6" mb={2}>Raspberry Pi · Systemstatus</Typography>
        <QueryState
          loading={health.isPending}
          error={health.error}
          retry={() => { void health.refetch(); }}
        />
        {state && !health.isError && (
          <Stack gap={1.5}>
            {[
              ['Datenbank', state.database === 'up' ? 'Verbunden' : 'Nicht verfügbar'],
              ['MQTT', state.mqtt === 'connected' ? 'Verbunden' : 'Nicht verbunden'],
              ...(typeof state.uptimeSeconds === 'number'
                ? [['Controller-Laufzeit', duration(state.uptimeSeconds)]] : []),
              ...(typeof state.rssBytes === 'number'
                ? [['Arbeitsspeicher (RSS)', (state.rssBytes / 1048576).toLocaleString('de-DE', {
                    maximumFractionDigits: 1,
                  }) + ' MiB']] : []),
            ].map(([label, value]) => (
              <Stack key={label} direction="row" justifyContent="space-between" gap={1}>
                <Typography variant="body2" color="text.secondary">{label}</Typography>
                <Typography variant="body2" fontWeight={600}>{value}</Typography>
              </Stack>
            ))}
            <Typography variant="caption" color="text.secondary">
              Stand {dateTime(state.timestamp)} · alle 10 Sekunden
            </Typography>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}

'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Box, Button, Card, CardContent, Divider, Stack, Typography } from '@mui/material';
import { api } from '@/lib/api';
import type { Settings } from '@/lib/types';
import { PageTitle, QueryState } from './common';
import { ContainerUptime } from './container-uptime';

const labels: Record<string, string> = {
  apiPort: 'API-Port',
  mqttConfigured: 'MQTT eingerichtet',
  mqttHost: 'MQTT-Server',
  authentication: 'Zugriff',
  sensorFreshnessSeconds: 'Maximales Messwertalter (Sekunden)',
  maxPumpDurationSeconds: 'Maximale Pumpenlaufzeit (Sekunden)',
  commandTimeoutSeconds: 'Bestätigungszeitlimit (Sekunden)',
  tankEmptyThresholdPercent: 'Tank-Mindestfüllstand (%)',
  mqttConnected: 'MQTT verbunden',
  mqttUrl: 'MQTT-Broker',
  mqttBroker: 'MQTT-Broker',
  environment: 'Umgebung',
  nodeOfflineSeconds: 'Offline-Erkennung (Sekunden)',
  maxIrrigationMl: 'Maximale Wassermenge (ml)',
  maxDurationSeconds: 'Maximale Pumpenlaufzeit (Sekunden)',
  timezone: 'Zeitzone',
  version: 'Version',
  authEnabled: 'Authentifizierung',
  offlineThresholdSeconds: 'Offline-Grenze (Sekunden)',
};
function printable(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Ja' : 'Nein';
  if (typeof value === 'object') return JSON.stringify(value);
  if (value === 'production') return 'Produktion';
  if (value === 'development') return 'Entwicklung';
  if (value === 'local-network-only') return 'Lokales Netzwerk';
  return String(value);
}
function ConfigCard({ title, values }: { title: string; values: Record<string, unknown> }) {
  return (
    <Card>
      <CardContent sx={{ p: 3 }}>
        <Typography variant="h6" mb={2}>
          {title}
        </Typography>
        {Object.entries(values).map(([key, value], index) => (
          <Box key={key}>
            {index > 0 && <Divider sx={{ my: 1.5 }} />}
            <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={1}>
              <Typography variant="body2" color="text.secondary">
                {labels[key] ?? key}
              </Typography>
              <Typography
                variant="body2"
                fontWeight={600}
                sx={{ overflowWrap: 'anywhere', maxWidth: { sm: '60%' } }}
              >
                {printable(value)}
              </Typography>
            </Stack>
          </Box>
        ))}
      </CardContent>
    </Card>
  );
}
export function SettingsView() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  return (
    <>
      <PageTitle
        title="Einstellungen"
        action={
          <Button component={Link} href="/onboarding" variant="outlined">
            Einrichtung öffnen
          </Button>
        }
      />
      <QueryState
        loading={settings.isPending}
        error={settings.error}
        retry={() => {
          void settings.refetch();
        }}
      />
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' },
          gap: 3,
          alignItems: 'start',
        }}
      >
        <ContainerUptime />
        {settings.data && <ConfigCard title="Sicherheitsgrenzen" values={settings.data.safety} />}
      </Box>
    </>
  );
}

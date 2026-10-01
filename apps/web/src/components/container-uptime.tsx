'use client';

import { useQuery } from '@tanstack/react-query';
import { Refresh } from '@mui/icons-material';
import {
  Alert,
  Box,
  Card,
  CardContent,
  IconButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { api, dateTime } from '@/lib/api';
import type { ContainerMonitor, ContainerStatus } from '@/lib/types';

const names: Record<ContainerStatus['service'], string> = {
  'growboss-web': 'Dashboard',
  'growboss-api': 'API',
  'growboss-db': 'Datenbank',
  'growboss-mqtt': 'MQTT',
  'growboss-firmware-builder': 'Firmware',
  'growboss-prometheus': 'Prometheus',
  'growboss-grafana': 'Grafana',
  'growboss-container-monitor': 'Monitor',
  'growboss-simulator': 'Simulator',
};

function duration(seconds: number | null) {
  if (seconds === null) return '—';
  if (seconds < 60) return `${seconds} Sek.`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} Min.`;
  const hours = Math.floor(seconds / 3600);
  if (hours >= 24) return `${Math.floor(hours / 24)} T. ${hours % 24} Std.`;
  return `${hours} Std. ${Math.floor((seconds % 3600) / 60)} Min.`;
}

function status(container: ContainerStatus) {
  if (container.state !== 'running') {
    const labels: Record<string, string> = {
      created: 'Erstellt',
      paused: 'Pausiert',
      restarting: 'Neustart',
      removing: 'Entfernt',
      exited: 'Gestoppt',
      dead: 'Fehler',
      missing: 'Fehlt',
      unknown: 'Unbekannt',
    };
    return {
      label: labels[container.state] ?? 'Unbekannt',
      color: container.state === 'dead' ? 'error.main' : 'text.secondary',
    };
  }
  if (container.health === 'unhealthy') return { label: 'Fehler', color: 'error.main' };
  if (container.health === 'starting') return { label: 'Startet', color: 'warning.main' };
  return { label: container.health === 'healthy' ? 'Gesund' : 'Läuft', color: 'success.main' };
}

export function ContainerUptime() {
  const monitor = useQuery({
    queryKey: ['container-status'],
    queryFn: () => api<ContainerMonitor>('/container-status'),
    refetchInterval: 10_000,
    retry: false,
  });
  const data = monitor.data;
  const available = data?.available && !monitor.isError;
  return (
    <Card>
      <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" mb={1}>
          <Box>
            <Typography variant="h6">Container-Uptime</Typography>
            {available && (
              <Typography variant="caption" color="text.secondary">
                {data.containers.filter((container) => container.state === 'running').length} /{' '}
                {data.containers.length} laufen
              </Typography>
            )}
          </Box>
          <Tooltip title="Aktualisieren">
            <span>
              <IconButton
                aria-label="Containerstatus aktualisieren"
                disabled={monitor.isFetching}
                onClick={() => {
                  void monitor.refetch();
                }}
              >
                <Refresh fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
        {monitor.isPending ? (
          <Typography variant="body2" color="text.secondary">
            Containerstatus wird geladen…
          </Typography>
        ) : !available ? (
          <Alert severity="info">
            {data?.reason === 'not_configured'
              ? 'Container-Monitor nicht eingerichtet.'
              : 'Container-Monitor derzeit nicht erreichbar.'}
          </Alert>
        ) : (
          <>
            <Table
              size="small"
              aria-label="Docker-Container und Laufzeiten"
              sx={{
                '& .MuiTableCell-root': { px: 0.75, py: 1.15, borderColor: 'divider' },
                '& tr:last-child td': { borderBottom: 0 },
              }}
            >
              <TableHead>
                <TableRow>
                  <TableCell>Container</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell align="right">Laufzeit</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.containers.map((container) => {
                  const indicator = status(container);
                  return (
                    <TableRow key={container.service}>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>
                          {names[container.service]}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" alignItems="center" spacing={0.75}>
                          <Box
                            component="span"
                            sx={{
                              width: 6,
                              height: 6,
                              flexShrink: 0,
                              borderRadius: '50%',
                              bgcolor: indicator.color,
                            }}
                          />
                          <Typography
                            variant="caption"
                            sx={{ whiteSpace: 'nowrap', color: indicator.color }}
                          >
                            {indicator.label}
                          </Typography>
                        </Stack>
                      </TableCell>
                      <TableCell align="right">
                        <Tooltip
                          title={`Start: ${container.startedAt ? dateTime(container.startedAt) : '—'} · Automatische Neustarts: ${container.restartCount ?? '—'}`}
                        >
                          <Typography
                            component="span"
                            variant="body2"
                            tabIndex={0}
                            sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
                          >
                            {duration(container.uptimeSeconds)}
                          </Typography>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <Typography component="p" variant="caption" color="text.secondary" sx={{ mt: 1.5 }}>
              Stand{' '}
              {new Intl.DateTimeFormat('de-DE', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              }).format(new Date(data.checkedAt))}{' '}
              · alle 10 Sekunden
            </Typography>
          </>
        )}
      </CardContent>
    </Card>
  );
}

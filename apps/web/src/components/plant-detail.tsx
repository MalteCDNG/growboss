'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowBack,
  DeleteOutline,
  EditOutlined,
  Close,
  HistoryOutlined,
  AutoAwesomeOutlined,
  WbSunnyOutlined,
  WaterDropOutlined,
} from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { api, dateTime } from '@/lib/api';
import type { Irrigation, Plant, Settings } from '@/lib/types';
import { latest, measurements, value } from '@/lib/readings';
import { QueryState, StatusChip } from './common';
import { IrrigationControl } from './irrigation';
import { LightEditor } from './light-editor';
import { ReadingChart } from './reading-chart';
import { Automations } from './automations';
import { PlantEditor } from './plant-editor';

export function PlantDetail({ id }: { id: string }) {
  const client = useQueryClient();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [measurement, setMeasurement] = useState('soil_moisture');
  const [panel, setPanel] = useState<'water' | 'light' | 'automation' | 'history' | null>(null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const plant = useQuery({ queryKey: ['plant', id], queryFn: () => api<Plant>(`/plants/${id}`) });
  const events = useQuery({
    queryKey: ['irrigation', id],
    queryFn: () => api<Irrigation[]>(`/plants/${id}/irrigation-events`),
    refetchInterval: (query) =>
      query.state.data?.some((event) => ['PENDING', 'SENT'].includes(event.status)) ? 1000 : 30000,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/plants/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['plants'] });
      void client.invalidateQueries({ queryKey: ['nodes'] });
      router.push('/plants');
    },
  });
  const current = plant.data;
  const profile = settings.data?.profiles.find((item) => item.key === current?.profileKey);
  const active =
    events.data?.find((event) => ['PENDING', 'SENT'].includes(event.status)) ??
    (current?.lastIrrigation &&
    ['PENDING', 'SENT'].includes(current.lastIrrigation.status) &&
    !events.data?.some(
      (event) =>
        event.id === current.lastIrrigation?.id && !['PENDING', 'SENT'].includes(event.status),
    )
      ? current.lastIrrigation
      : null);
  const metricKeys = [
    'soil_moisture',
    'temperature',
    'humidity',
    'water_level',
    ...['ec', 'ph'].filter((key) => current && latest(current, key)),
  ];
  return (
    <>
      <QueryState
        loading={plant.isPending}
        error={plant.error}
        retry={() => {
          void plant.refetch();
        }}
      />
      {current && (
        <>
          <Stack direction="row" alignItems="center" gap={1} mb={0.5}>
            <Tooltip title="Alle Pflanzen">
              <IconButton component={Link} href="/plants" aria-label="Alle Pflanzen">
                <ArrowBack fontSize="small" />
              </IconButton>
            </Tooltip>
            <Typography
              component="h1"
              variant="h4"
              sx={{ flex: 1, minWidth: 0, fontSize: { xs: 24, sm: 28 } }}
            >
              {current.name}
            </Typography>
            <Tooltip title="Pflanze bearbeiten">
              <IconButton aria-label="Pflanze bearbeiten" onClick={() => setEditing(true)}>
                <EditOutlined fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Pflanze löschen">
              <IconButton
                aria-label="Pflanze löschen"
                color="error"
                onClick={() => setDeleting(true)}
              >
                <DeleteOutline fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
          <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1} mb={1.5}>
            <Typography variant="caption" color="text.secondary">
              {current.species} · {current.node?.nodeKey ?? 'Ohne Node'}
            </Typography>
            <Tooltip title={`Letzter Kontakt: ${dateTime(current.node?.lastSeenAt)}`}>
              <span>
                <StatusChip status={current.node?.status ?? 'UNKNOWN'} />
              </span>
            </Tooltip>
          </Stack>
          {current.node?.status !== 'ONLINE' && (
            <Alert severity="warning" sx={{ mb: 1.5 }}>
              Keine Live-Daten · letzter gespeicherter Stand.
            </Alert>
          )}
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: {
                xs: 'repeat(2, minmax(0, 1fr))',
                sm: `repeat(${Math.min(metricKeys.length, 4)}, minmax(0, 1fr))`,
                lg: `repeat(${metricKeys.length}, minmax(0, 1fr))`,
              },
              border: 1,
              borderColor: 'divider',
              borderRadius: 1,
              overflow: 'hidden',
              mb: 1.5,
            }}
          >
            {metricKeys.map((key) => {
              const reading = latest(current, key);
              const freshness = settings.data?.safety.sensorFreshnessSeconds;
              const stale = Boolean(
                reading &&
                (current.node?.status !== 'ONLINE' ||
                  (typeof freshness === 'number' &&
                    Date.now() - Date.parse(reading.timestamp) > freshness * 1000)),
              );
              return (
                <Tooltip
                  key={key}
                  title={
                    reading
                      ? `${stale ? 'Letzte Messung' : 'Messung'}: ${dateTime(reading.timestamp)}`
                      : 'Noch keine Messung'
                  }
                >
                  <ButtonBase
                    aria-label={`${measurements[key].label}: ${value(current, key)}`}
                    aria-pressed={measurement === key}
                    onClick={() => setMeasurement(key)}
                    sx={{
                      display: 'block',
                      minWidth: 0,
                      textAlign: 'left',
                      px: { xs: 1.5, sm: 2 },
                      py: 1,
                      borderBottom: 2,
                      borderColor: measurement === key ? 'primary.main' : 'transparent',
                      bgcolor: measurement === key ? 'action.selected' : 'background.paper',
                      '&.Mui-focusVisible': {
                        outline: '2px solid',
                        outlineColor: 'primary.main',
                        outlineOffset: -3,
                      },
                    }}
                  >
                    <Typography
                      component="span"
                      variant="caption"
                      color="text.secondary"
                      display="block"
                    >
                      {measurements[key].label}
                      {stale ? ' · alt' : ''}
                    </Typography>
                    <Typography
                      component="span"
                      sx={{
                        fontSize: 21,
                        fontWeight: 700,
                        color: stale ? 'text.secondary' : 'text.primary',
                      }}
                    >
                      {value(current, key)}
                    </Typography>
                  </ButtonBase>
                </Tooltip>
              );
            })}
          </Box>
          {active && (
            <Alert
              severity="info"
              sx={{ mb: 1.5 }}
              action={
                <Button color="inherit" onClick={() => setPanel('water')}>
                  Ansehen
                </Button>
              }
            >
              Bewässerung läuft · {active.requestedMl} ml angefordert.
            </Alert>
          )}
          <ReadingChart
            plantId={id}
            measurement={measurement}
            onMeasurementChange={setMeasurement}
            targetRange={
              profile
                ? [profile.irrigation.moisture.targetMin, profile.irrigation.moisture.targetMax]
                : undefined
            }
          />
          <Stack direction="row" flexWrap="wrap" gap={1} mt={1.5}>
            <Button
              variant="outlined"
              aria-label="Bewässerung öffnen"
              startIcon={<WaterDropOutlined />}
              onClick={() => setPanel('water')}
            >
              Bewässerung
            </Button>
            <Button
              variant="outlined"
              aria-label="Lichtsteuerung öffnen"
              startIcon={<WbSunnyOutlined />}
              onClick={() => setPanel('light')}
            >
              Licht ·{' '}
              {current.node?.status !== 'ONLINE' || !current.lightState?.confirmedAt
                ? 'Unbekannt'
                : current.lightState.on
                  ? `${current.lightState.brightnessPercent} %`
                  : 'Aus'}
            </Button>
            <Button
              aria-label="Automationen öffnen"
              startIcon={<AutoAwesomeOutlined />}
              onClick={() => setPanel('automation')}
            >
              Automationen
            </Button>
            <Button
              aria-label="Verlauf öffnen"
              startIcon={<HistoryOutlined />}
              onClick={() => setPanel('history')}
            >
              Verlauf
            </Button>
          </Stack>
          <Dialog open={panel !== null} onClose={() => setPanel(null)} fullWidth maxWidth="sm">
            <DialogTitle
              sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', py: 1 }}
            >
              <Typography component="span" fontWeight={700}>
                {panel === 'water'
                  ? 'Bewässerung'
                  : panel === 'light'
                    ? 'Licht'
                    : panel === 'automation'
                      ? 'Automationen'
                      : 'Bewässerungsverlauf'}
              </Typography>
              <IconButton aria-label="Bereich schließen" onClick={() => setPanel(null)}>
                <Close fontSize="small" />
              </IconButton>
            </DialogTitle>
            <DialogContent sx={{ p: 0, '& .MuiCard-root': { border: 0, boxShadow: 'none' } }}>
              {panel === 'water' && <IrrigationControl plant={current} />}
              {panel === 'light' && <LightEditor plant={current} />}
              {panel === 'automation' && <Automations plantId={id} />}
              {panel === 'history' && (
                <Card>
                  <CardContent sx={{ p: 3 }}>
                    <Typography variant="h6" mb={2}>
                      Bewässerungshistorie
                    </Typography>
                    <QueryState
                      loading={events.isPending}
                      error={events.error}
                      retry={() => {
                        void events.refetch();
                      }}
                    />
                    {events.data?.length === 0 && (
                      <Typography variant="body2" color="text.secondary">
                        Noch keine Bewässerung.
                      </Typography>
                    )}
                    {events.data?.slice(0, 20).map((event, index) => (
                      <Box key={event.id}>
                        {index > 0 && <Divider sx={{ my: 1.5 }} />}
                        <Stack
                          direction={{ xs: 'column', sm: 'row' }}
                          gap={1}
                          justifyContent="space-between"
                        >
                          <Box>
                            <Typography variant="body2" fontWeight={600}>
                              {event.status === 'COMPLETED'
                                ? 'Abgeschlossen'
                                : event.status === 'FAILED'
                                  ? 'Fehlgeschlagen'
                                  : event.status === 'TIMED_OUT'
                                    ? 'Zeitlimit erreicht'
                                    : 'Wird ausgeführt'}{' '}
                              · {event.actualMl ?? '—'} ml bestätigt
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {dateTime(event.startedAt)} · Angefordert {event.requestedMl} ml ·{' '}
                              {event.source === 'MANUAL' ? 'Manuell' : 'Automation'}
                            </Typography>
                          </Box>
                          {event.errorMessage && (
                            <Typography variant="body2" color="error">
                              {event.errorMessage}
                            </Typography>
                          )}
                        </Stack>
                      </Box>
                    ))}
                  </CardContent>
                </Card>
              )}
            </DialogContent>
          </Dialog>
          {editing && <PlantEditor plant={current} onClose={() => setEditing(false)} />}
          <Dialog open={deleting} onClose={remove.isPending ? undefined : () => setDeleting(false)}>
            <DialogTitle>Pflanze löschen?</DialogTitle>
            <DialogContent>
              <Typography>
                {current.name} wird archiviert und aus der Übersicht entfernt. Ihr Node wird
                freigegeben und Zeitpläne sowie Automationen werden deaktiviert.
              </Typography>
              <Typography variant="body2" color="text.secondary" mt={1}>
                Bewässerungshistorie und Audit-Daten bleiben gespeichert.
              </Typography>
              {remove.error && (
                <Alert severity="error" sx={{ mt: 2 }}>
                  {remove.error.message}
                </Alert>
              )}
            </DialogContent>
            <DialogActions sx={{ p: 2 }}>
              <Button onClick={() => setDeleting(false)} disabled={remove.isPending}>
                Abbrechen
              </Button>
              <Button
                color="error"
                variant="contained"
                onClick={() => remove.mutate()}
                disabled={remove.isPending}
              >
                Pflanze löschen
              </Button>
            </DialogActions>
          </Dialog>
        </>
      )}
    </>
  );
}

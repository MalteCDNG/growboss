'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lightScheduleSchema, type LightScheduleInput } from '@growboss/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  FormControlLabel,
  Slider,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { WbSunnyOutlined } from '@mui/icons-material';
import { api, json } from '@/lib/api';
import type { LightSchedule, Plant } from '@/lib/types';
import { QueryState } from './common';

const defaults: LightScheduleInput = {
  enabled: false,
  startTime: '06:00',
  endTime: '22:00',
  brightnessPercent: 80,
  timezone: 'Europe/Berlin',
};
function ScheduleForm({ plant, initial }: { plant: Plant; initial: LightScheduleInput }) {
  const client = useQueryClient();
  const [form, setForm] = useState(initial);
  const [validation, setValidation] = useState('');
  const save = useMutation({
    mutationFn: (body: LightScheduleInput) =>
      api<LightSchedule>(`/plants/${plant.id}/light-schedule`, { method: 'PUT', body: json(body) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['light-schedule', plant.id] });
    },
  });
  const submit = () => {
    const parsed = lightScheduleSchema.safeParse(form);
    if (!parsed.success) {
      setValidation(
        'Bitte unterschiedliche Start- und Endzeiten, eine gültige IANA-Zeitzone und eine Helligkeit von 0 bis 100 % eingeben.',
      );
      return;
    }
    setValidation('');
    save.mutate(parsed.data);
  };
  return (
    <Stack spacing={2}>
      <FormControlLabel
        control={
          <Switch
            checked={form.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          />
        }
        label="Lichtzeitplan aktiv"
      />
      <Stack direction="row" spacing={2}>
        <TextField
          type="time"
          label="Licht an"
          value={form.startTime}
          onChange={(e) => setForm({ ...form, startTime: e.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
        />
        <TextField
          type="time"
          label="Licht aus"
          value={form.endTime}
          onChange={(e) => setForm({ ...form, endTime: e.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
        />
      </Stack>
      <TextField
        label="Zeitzone"
        value={form.timezone}
        onChange={(e) => setForm({ ...form, timezone: e.target.value })}
        helperText="IANA-Zeitzone, z. B. Europe/Berlin. Sommerzeit wird berücksichtigt."
      />
      <Typography variant="body2">
        Helligkeit: <strong>{form.brightnessPercent} %</strong>
      </Typography>
      <Slider
        aria-label="Helligkeit"
        value={form.brightnessPercent}
        onChange={(_, brightness) => setForm({ ...form, brightnessPercent: Number(brightness) })}
        min={0}
        max={100}
        valueLabelDisplay="auto"
      />
      <Typography variant="caption" color="text.secondary">
        Zeiträume über Mitternacht werden unterstützt. Änderungen werden beim nächsten Abgleich an
        den Node gesendet.
      </Typography>
      {(validation || save.error) && (
        <Alert severity="error">{validation || save.error?.message}</Alert>
      )}
      {save.isSuccess && <Alert severity="success">Lichtzeitplan gespeichert.</Alert>}
      <Button variant="outlined" onClick={submit} disabled={save.isPending}>
        {save.isPending ? 'Wird gespeichert…' : 'Zeitplan speichern'}
      </Button>
    </Stack>
  );
}
export function LightEditor({ plant }: { plant: Plant }) {
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<import('@/lib/types').Settings>('/settings'),
  });
  const schedule = useQuery({
    queryKey: ['light-schedule', plant.id],
    queryFn: () => api<LightSchedule | null>(`/plants/${plant.id}/light-schedule`),
  });
  const manual = useMutation({
    mutationFn: (on: boolean) =>
      api<unknown>(`/plants/${plant.id}/light`, {
        method: 'PUT',
        body: json({
          on,
          brightnessPercent:
            plant.lightState?.brightnessPercent || schedule.data?.brightnessPercent || 80,
        }),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['plant', plant.id] });
    },
  });
  const timeoutSeconds = Number(settings.data?.safety.commandTimeoutSeconds ?? 60);
  const unconfirmed = plant.lightState?.confirmedAt === null;
  const failed = Boolean(
    plant.lightState &&
    unconfirmed &&
    (plant.lightState.commandId === null ||
      Date.now() - new Date(plant.lightState.updatedAt).getTime() > timeoutSeconds * 1000),
  );
  const awaiting = unconfirmed && !failed;
  return (
    <Card>
      <CardContent sx={{ p: 3 }}>
        <Stack direction="row" spacing={1} alignItems="center" mb={1}>
          <WbSunnyOutlined color="secondary" />
          <Typography variant="h6">Licht</Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary" mb={2}>
          {failed
            ? 'Der Lichtcommand wurde nicht bestätigt. Der tatsächliche Zustand ist unbekannt.'
            : awaiting
              ? 'Lichtcommand gesendet · Warte auf Node-Bestätigung'
              : plant.lightState
                ? `Gemeldeter Zustand: ${plant.lightState.on ? `An · ${plant.lightState.brightnessPercent} %` : 'Aus'}`
                : 'Noch kein bestätigter Lichtzustand vorhanden.'}
        </Typography>
        <Stack direction="row" spacing={1} mb={2}>
          <Button
            size="small"
            variant="outlined"
            disabled={plant.node?.status !== 'ONLINE' || manual.isPending || awaiting}
            onClick={() => manual.mutate(true)}
          >
            Licht einschalten
          </Button>
          <Button
            size="small"
            variant="outlined"
            disabled={plant.node?.status !== 'ONLINE' || manual.isPending || awaiting}
            onClick={() => manual.mutate(false)}
          >
            Licht ausschalten
          </Button>
        </Stack>
        {manual.error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {manual.error.message}
          </Alert>
        )}
        <QueryState
          loading={schedule.isPending}
          error={schedule.error}
          retry={() => {
            void schedule.refetch();
          }}
        />
        {!schedule.isPending && !schedule.isError && (
          <ScheduleForm
            key={schedule.data?.id ?? 'new'}
            plant={plant}
            initial={
              schedule.data
                ? {
                    enabled: schedule.data.enabled,
                    startTime: schedule.data.startTime,
                    endTime: schedule.data.endTime,
                    brightnessPercent: schedule.data.brightnessPercent,
                    timezone: schedule.data.timezone,
                  }
                : defaults
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

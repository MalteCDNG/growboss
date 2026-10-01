'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lightScheduleSchema, type LightScheduleInput } from '@growboss/contracts';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { api, json } from '@/lib/api';
import type { LightSchedule, Plant } from '@/lib/types';
import { QueryState } from './common';

export function scheduleInput(schedule: LightSchedule): LightScheduleInput {
  return {
    enabled: schedule.enabled,
    startTime: schedule.startTime,
    endTime: schedule.endTime,
    brightnessPercent: schedule.brightnessPercent,
    timezone: schedule.timezone,
  };
}
function LightForm({
  plant,
  initial,
  onDone,
  onBack,
}: {
  plant: Plant;
  initial: LightSchedule | null;
  onDone: () => void;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const [form, setForm] = useState<LightScheduleInput>(
    initial
      ? scheduleInput(initial)
      : {
          enabled: false,
          startTime: '06:00',
          endTime: '22:00',
          brightnessPercent: 80,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin',
        },
  );
  const [dirty, setDirty] = useState(false);
  const [validation, setValidation] = useState('');
  const [confirm, setConfirm] = useState(false);
  const update = (changed: Partial<LightScheduleInput>) => {
    setForm({ ...form, ...changed });
    setDirty(true);
  };
  const save = useMutation({
    retry: false,
    mutationFn: (input: LightScheduleInput) =>
      api<LightSchedule>(`/plants/${plant.id}/light-schedule`, {
        method: 'PUT',
        body: json(input),
      }),
    onSuccess: (schedule) => {
      client.setQueryData(['light-schedule', plant.id], schedule);
      onDone();
    },
    onSettled: () => setConfirm(false),
  });
  const submit = () => {
    if (initial && JSON.stringify(form) === JSON.stringify(scheduleInput(initial))) {
      onDone();
      return;
    }
    const parsed = lightScheduleSchema.safeParse(form);
    if (!parsed.success) {
      setValidation(
        'Bitte unterschiedliche Zeiten im Format HH:mm, eine IANA-Zeitzone und 0–100 % Helligkeit eingeben.',
      );
      return;
    }
    setValidation('');
    if (parsed.data.enabled) setConfirm(true);
    else save.mutate(parsed.data);
  };
  return (
    <Stack spacing={2.5}>
      <Typography variant="body2" color="text.secondary">
        Lichtzeiten richten sich nach lokaler Zeit. Bestehende Pläne bleiben erhalten.
      </Typography>
      {!initial && (
        <Typography variant="caption" color="text.secondary">
          Optionaler Vorschlag · noch nicht gespeichert
        </Typography>
      )}
      <FormControlLabel
        label="Lichtplan aktiv"
        control={
          <Switch
            checked={form.enabled}
            disabled={save.isPending}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
        }
      />
      <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
        <TextField
          label="Licht an"
          type="time"
          value={form.startTime}
          disabled={save.isPending}
          onChange={(event) => update({ startTime: event.target.value })}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { step: 60 } }}
        />
        <TextField
          label="Licht aus"
          type="time"
          value={form.endTime}
          disabled={save.isPending}
          onChange={(event) => update({ endTime: event.target.value })}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { step: 60 } }}
        />
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
        <TextField
          label="Helligkeit (%)"
          type="number"
          value={form.brightnessPercent}
          disabled={save.isPending}
          onChange={(event) => update({ brightnessPercent: Number(event.target.value) })}
          slotProps={{ htmlInput: { min: 0, max: 100, step: 1 } }}
        />
        <TextField
          label="Zeitzone"
          value={form.timezone}
          disabled={save.isPending}
          onChange={(event) => update({ timezone: event.target.value })}
          helperText="IANA, z. B. Europe/Berlin · Sommerzeit automatisch"
        />
      </Stack>
      {form.enabled && (
        <Alert severity="info">
          Ein aktiver Plan kann das Licht sofort schalten. Ein freigegebener Lichtaktor ist
          erforderlich.
        </Alert>
      )}
      {(validation || save.error) && (
        <Alert severity="error">{validation || save.error?.message}</Alert>
      )}
      <Stack
        direction={{ xs: 'column-reverse', sm: 'row' }}
        gap={1}
        justifyContent="space-between"
        pt={1}
      >
        <Button onClick={onBack} disabled={save.isPending}>
          Zurück
        </Button>
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}>
          <Button onClick={onDone} disabled={save.isPending}>
            Licht später einrichten
          </Button>
          <Button
            variant="contained"
            onClick={submit}
            disabled={save.isPending || (!initial && !dirty)}
          >
            {save.isPending ? 'Wird gespeichert…' : 'Speichern & weiter'}
          </Button>
        </Stack>
      </Stack>
      <Dialog
        open={confirm}
        onClose={save.isPending ? undefined : () => setConfirm(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Lichtplan anwenden?</DialogTitle>
        <DialogContent>Diese Änderung kann das Licht sofort schalten.</DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setConfirm(false)} disabled={save.isPending}>
            Abbrechen
          </Button>
          <Button variant="contained" disabled={save.isPending} onClick={() => save.mutate(form)}>
            Plan anwenden
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

export function OnboardingLight({
  plant,
  onDone,
  onBack,
}: {
  plant: Plant | null;
  onDone: () => void;
  onBack: () => void;
}) {
  const schedule = useQuery({
    queryKey: ['light-schedule', plant?.id],
    queryFn: () => api<LightSchedule | null>(`/plants/${plant!.id}/light-schedule`),
    enabled: Boolean(plant),
  });
  if (!plant?.nodeId)
    return (
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          Licht lässt sich nach der Node-Zuweisung einrichten. Ein vorhandener Plan bleibt
          unverändert.
        </Typography>
        <Stack direction="row" justifyContent="space-between" gap={1}>
          <Button onClick={onBack}>Zurück</Button>
          <Button variant="contained" onClick={onDone}>
            Licht später einrichten
          </Button>
        </Stack>
      </Stack>
    );
  return (
    <>
      <QueryState
        loading={schedule.isPending}
        error={schedule.error}
        retry={() => {
          void schedule.refetch();
        }}
      />
      {(schedule.isPending || schedule.isError) && <Button onClick={onBack}>Zurück</Button>}
      {schedule.data !== undefined && !schedule.isError && (
        <LightForm
          key={plant.id}
          plant={plant}
          initial={schedule.data}
          onDone={onDone}
          onBack={onBack}
        />
      )}
    </>
  );
}

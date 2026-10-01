'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  Divider,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { api, json } from '@/lib/api';
import { deviceLabel } from '@/lib/devices';
import type { Device, Node, Plant, Settings } from '@/lib/types';
import { QueryState, StatusChip } from './common';

function DeviceForm({
  node,
  settings,
  plant,
  onDone,
  onBack,
}: {
  node: Node;
  settings?: Settings;
  plant: Plant;
  onDone: () => void;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const baseline = useRef(new Map(node.devices.map((device) => [device.id, device])));
  const [draft, setDraft] = useState(
    Object.fromEntries(
      node.devices.map((device) => [
        device.id,
        {
          enabled: device.enabled,
          calibration: String(device.metadata.calibrationMlPerSecond ?? ''),
        },
      ]),
    ),
  );
  const [validation, setValidation] = useState('');
  const profile = settings?.profiles.find((item) => item.key === plant.profileKey);
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      const changes: { id: string; body: Record<string, unknown> }[] = [];
      for (const [id, form] of Object.entries(draft)) {
        const original = baseline.current.get(id)!;
        const body: Record<string, unknown> = {};
        if (form.enabled !== original.enabled) body.enabled = form.enabled;
        if (original.type.includes('pump')) {
          const previous = original.metadata.calibrationMlPerSecond;
          const calibration = form.calibration.trim() ? Number(form.calibration) : null;
          if (
            calibration !== null &&
            (!Number.isFinite(calibration) || calibration <= 0 || calibration > 1000)
          )
            throw new Error('Förderleistung muss größer als 0 und höchstens 1000 ml/s sein.');
          if (
            calibration === null &&
            (previous !== undefined || (form.enabled && !original.enabled))
          )
            throw new Error('Bitte die gemessene Pumpenförderleistung eintragen.');
          if (calibration !== null && calibration !== previous)
            body.calibrationMlPerSecond = calibration;
        }
        if (Object.keys(body).length) changes.push({ id, body });
      }
      // Preserve successful partial saves; retries only write remaining changes.
      for (const change of changes) {
        const updated = await api<Device>(`/devices/${change.id}`, {
          method: 'PATCH',
          body: json(change.body),
        });
        baseline.current.set(updated.id, updated);
        client.setQueryData<Node[]>(['nodes'], (nodes) =>
          nodes?.map((item) =>
            item.id === node.id
              ? {
                  ...item,
                  devices: item.devices.map((device) =>
                    device.id === updated.id ? updated : device,
                  ),
                }
              : item,
          ),
        );
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['nodes'] });
      void client.invalidateQueries({ queryKey: ['plant', plant.id] });
      onDone();
    },
  });
  return (
    <Stack spacing={2.5}>
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
        <Typography fontWeight={600}>
          {node.displayName} · {node.nodeKey}
        </Typography>
        <StatusChip status={node.status} />
      </Stack>
      {node.status !== 'ONLINE' && (
        <Alert severity="info">
          Einstellungen werden gespeichert. Nutzung erst mit verbundenem Node.
        </Alert>
      )}
      <Typography variant="body2" color="text.secondary">
        Sensoren messen, Aktoren steuern. Freigaben erhalten bestehende Pläne; aktives Licht kann
        sofort schalten. Hier läuft kein Pumpentest.
      </Typography>
      {node.devices.length === 0 && (
        <Typography color="text.secondary">Noch keine Geräte gemeldet.</Typography>
      )}
      {node.devices
        .filter((device) => draft[device.id])
        .map((device) => (
          <Box key={device.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              justifyContent="space-between"
              gap={1}
              alignItems={{ sm: 'center' }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" fontWeight={600}>
                  {device.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {device.category === 'ACTUATOR' ? 'Aktor' : 'Sensor'} · {deviceLabel(device.type)}
                </Typography>
              </Box>
              <FormControlLabel
                label="Freigegeben"
                control={
                  <Switch
                    checked={draft[device.id].enabled}
                    disabled={save.isPending}
                    slotProps={{ input: { 'aria-label': `${device.name} freigeben` } }}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        [device.id]: { ...draft[device.id], enabled: event.target.checked },
                      })
                    }
                  />
                }
              />
            </Stack>
            {device.type.includes('pump') && (
              <TextField
                label={`Förderleistung ${device.name} (ml/s)`}
                type="number"
                value={draft[device.id].calibration}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    [device.id]: { ...draft[device.id], calibration: event.target.value },
                  })
                }
                disabled={save.isPending}
                slotProps={{ htmlInput: { min: 0.001, max: 1000, step: 'any' } }}
                helperText="Gemessene Förderleistung, keine Schätzung."
                sx={{ mt: 1.5 }}
              />
            )}
          </Box>
        ))}
      {profile && (
        <Box sx={{ bgcolor: '#f6f9f5', borderRadius: 1, p: 2 }}>
          <Typography variant="body2" fontWeight={600}>
            {profile.name} · Sicherheitsgrenzen
          </Typography>
          <Typography variant="body2" color="text.secondary" mt={0.5}>
            {profile.irrigation.limits.maxPerCycleMl} ml/Vorgang ·{' '}
            {profile.irrigation.limits.minimumIntervalMinutes} min Pause ·{' '}
            {profile.irrigation.limits.maxPerDayMl} ml/Tag
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Tankstatus, Messwertalter und Laufzeit prüft der Controller.
          </Typography>
        </Box>
      )}
      <Divider />
      {(validation || save.error) && (
        <Alert severity="error">{validation || save.error?.message}</Alert>
      )}
      <Stack direction={{ xs: 'column-reverse', sm: 'row' }} justifyContent="space-between" gap={1}>
        <Button onClick={onBack} disabled={save.isPending}>
          Zurück
        </Button>
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}>
          <Button onClick={onDone} disabled={save.isPending}>
            Weiter ohne Änderungen
          </Button>
          <Button
            variant="contained"
            onClick={() => {
              setValidation('');
              save.mutate();
            }}
            disabled={save.isPending}
          >
            {save.isPending ? 'Wird gespeichert…' : 'Speichern & weiter'}
          </Button>
        </Stack>
      </Stack>
    </Stack>
  );
}

export function OnboardingDevices({
  plant,
  onDone,
  onBack,
}: {
  plant: Plant | null;
  onDone: () => void;
  onBack: () => void;
}) {
  const nodes = useQuery({
    queryKey: ['nodes'],
    queryFn: () => api<Node[]>('/nodes'),
    enabled: Boolean(plant?.nodeId),
  });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const node = nodes.data?.find((item) => item.id === plant?.nodeId);
  if (!plant?.nodeId)
    return (
      <Stack spacing={2.5}>
        <Typography color="text.secondary">
          Ohne Node sind noch keine Geräte verfügbar. Du kannst sie später unter Nodes freigeben.
        </Typography>
        <Stack direction="row" justifyContent="space-between" gap={1}>
          <Button onClick={onBack}>Zurück</Button>
          <Button variant="contained" onClick={onDone}>
            Weiter ohne Geräte
          </Button>
        </Stack>
      </Stack>
    );
  return (
    <>
      <QueryState
        loading={nodes.isPending}
        error={nodes.error}
        retry={() => {
          void nodes.refetch();
        }}
      />
      {(nodes.isPending || nodes.isError) && <Button onClick={onBack}>Zurück</Button>}
      {node && (
        <DeviceForm
          key={node.id}
          node={node}
          settings={settings.data}
          plant={plant}
          onDone={onDone}
          onBack={onBack}
        />
      )}
      {!nodes.isPending && !nodes.isError && !node && (
        <Stack spacing={2}>
          <Alert severity="warning">Der zugewiesene Node ist nicht verfügbar.</Alert>
          <Button onClick={onDone}>Weiter ohne Geräte</Button>
        </Stack>
      )}
    </>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { irrigationRequestSchema } from '@growboss/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { WaterDropOutlined } from '@mui/icons-material';
import { api, json } from '@/lib/api';
import type { Irrigation, Plant, Settings } from '@/lib/types';

export function IrrigationControl({ plant }: { plant: Plant }) {
  const client = useQueryClient();
  const [amount, setAmount] = useState('150');
  const [confirm, setConfirm] = useState(false);
  const [validation, setValidation] = useState('');
  const initialEvent =
    plant.lastIrrigation && ['PENDING', 'SENT'].includes(plant.lastIrrigation.status)
      ? plant.lastIrrigation
      : null;
  const [trackedId, setTrackedId] = useState<string | null>(initialEvent?.id ?? null);
  const [submitted, setSubmitted] = useState<Irrigation | null>(initialEvent);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const profile = settings.data?.profiles.find((item) => item.key === plant.profileKey);
  const max = profile?.irrigation.limits.maxPerCycleMl;
  const history = useQuery({
    queryKey: ['irrigation', plant.id],
    queryFn: () => api<Irrigation[]>(`/plants/${plant.id}/irrigation-events`),
    refetchInterval: (query) => {
      const tracked =
        query.state.data?.find((item) => item.id === trackedId) ?? submitted ?? initialEvent;
      return query.state.data?.some((item) => ['PENDING', 'SENT'].includes(item.status)) ||
        (tracked && ['PENDING', 'SENT'].includes(tracked.status))
        ? 1000
        : 30_000;
    },
  });
  const pending =
    history.data?.find((item) => ['PENDING', 'SENT'].includes(item.status)) ??
    (initialEvent &&
    !history.data?.some(
      (item) => item.id === initialEvent.id && !['PENDING', 'SENT'].includes(item.status),
    )
      ? initialEvent
      : null);
  const event =
    pending ?? history.data?.find((item) => item.id === trackedId) ?? submitted ?? initialEvent;
  const active = event && ['PENDING', 'SENT'].includes(event.status);
  const terminal = event && !active;
  const online = plant.node?.status === 'ONLINE';
  const mutation = useMutation({
    mutationFn: () =>
      api<Irrigation>(`/plants/${plant.id}/irrigate`, {
        method: 'POST',
        body: json({ amountMl: Number(amount) }),
      }),
    onSuccess: (result) => {
      setSubmitted(result);
      setTrackedId(result.id);
      void client.invalidateQueries({ queryKey: ['irrigation', plant.id] });
    },
    onSettled: () => setConfirm(false),
  });
  useEffect(() => {
    if (pending && pending.id !== trackedId) {
      setTrackedId(pending.id);
      setSubmitted(pending);
    }
  }, [pending, trackedId]);
  useEffect(() => {
    if (terminal) {
      void client.invalidateQueries({ queryKey: ['plant', plant.id] });
      void client.invalidateQueries({ queryKey: ['plants'] });
    }
  }, [terminal, client, plant.id]);
  const request = () => {
    const parsed = irrigationRequestSchema.safeParse({ amountMl: Number(amount) });
    if (!parsed.success || (max && Number(amount) > max)) {
      setValidation(`Bitte eine ganze Menge zwischen 1 und ${max ?? 1000} ml eingeben.`);
      return;
    }
    setValidation('');
    mutation.reset();
    setConfirm(true);
  };
  return (
    <Card>
      <CardContent sx={{ p: 3 }}>
        <Stack direction="row" spacing={1} alignItems="center" mb={1}>
          <WaterDropOutlined color="primary" />
          <Typography variant="h6">Bewässerung</Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary" mb={2}>
          Eine begrenzte Wassermenge anfordern. Der Node bestätigt die tatsächlich abgegebene Menge.
        </Typography>
        {!online && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            Node offline: Die Bewässerung ist gesperrt.
          </Alert>
        )}
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1.5}
          alignItems={{ sm: 'flex-start' }}
        >
          <TextField
            label="Wassermenge (ml)"
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={!online || mutation.isPending || Boolean(active)}
            slotProps={{ htmlInput: { min: 1, max: max ?? 1000, step: 1 } }}
            helperText={
              max
                ? `Profilgrenze: ${max} ml pro Vorgang`
                : 'Sicherheitsgrenzen werden vom Controller geprüft.'
            }
          />
          <Button
            variant="contained"
            startIcon={<WaterDropOutlined />}
            onClick={request}
            disabled={!online || mutation.isPending || Boolean(active)}
            sx={{ whiteSpace: 'nowrap', minWidth: 155 }}
          >
            Bewässern
          </Button>
        </Stack>
        {validation && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {validation}
          </Alert>
        )}
        {mutation.error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {mutation.error.message}
          </Alert>
        )}
        {active && (
          <>
            <LinearProgress sx={{ mt: 3, mb: 1 }} />
            <Typography variant="body2" role="status">
              {event.status === 'PENDING'
                ? 'Bewässerung wird vorbereitet…'
                : 'Command gesendet. Warte auf Bestätigung vom Node…'}
            </Typography>
          </>
        )}
        {event?.status === 'COMPLETED' && (
          <Alert severity="success" sx={{ mt: 2 }}>
            Bewässerung abgeschlossen: {event.actualMl ?? 'Unbekannte Menge'} ml bestätigt
            (angefordert: {event.requestedMl} ml).
          </Alert>
        )}
        {event && ['FAILED', 'TIMED_OUT'].includes(event.status) && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {event.status === 'TIMED_OUT'
              ? 'Keine Bestätigung innerhalb des Zeitlimits.'
              : 'Bewässerung fehlgeschlagen.'}{' '}
            {event.errorMessage}
          </Alert>
        )}
        {history.isError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            Der Ausführungsstatus konnte nicht geladen werden. {history.error.message}
          </Alert>
        )}
        <Dialog open={confirm} onClose={mutation.isPending ? undefined : () => setConfirm(false)}>
          <DialogTitle>Bewässerung bestätigen</DialogTitle>
          <DialogContent>
            <Typography>
              Möchtest du <strong>{plant.name}</strong> mit <strong>{amount} ml</strong> bewässern?
            </Typography>
            <Typography variant="body2" color="text.secondary" mt={1}>
              Cooldown, Tankstatus und Tageslimit werden vor dem Senden geprüft.
            </Typography>
          </DialogContent>
          <DialogActions sx={{ p: 2 }}>
            <Button onClick={() => setConfirm(false)} disabled={mutation.isPending}>
              Abbrechen
            </Button>
            <Button
              onClick={() => mutation.mutate()}
              variant="contained"
              disabled={mutation.isPending || !online || Boolean(active)}
            >
              {mutation.isPending ? 'Wird angefordert…' : 'Jetzt bewässern'}
            </Button>
          </DialogActions>
        </Dialog>
      </CardContent>
    </Card>
  );
}

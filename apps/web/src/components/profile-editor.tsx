'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createProfileSchema, type Profile } from '@growboss/contracts';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Switch,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { api, json } from '@/lib/api';

export function ProfileEditor({
  profiles,
  profile: existing,
  onClose,
}: {
  profiles: Profile[];
  profile?: Profile;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [template, setTemplate] = useState(profiles[0]?.key ?? '');
  const initial = existing ?? profiles[0];
  const [lightingEnabled, setLightingEnabled] = useState(
    existing ? Boolean(existing.lighting) : true,
  );
  const [climateEnabled, setClimateEnabled] = useState(existing ? Boolean(existing.climate) : true);
  const fields = (profile?: Profile) => ({
    min: String(profile?.irrigation.moisture.targetMin ?? 40),
    max: String(profile?.irrigation.moisture.targetMax ?? 65),
    cycle: String(profile?.irrigation.limits.maxPerCycleMl ?? 100),
    pause: String(profile?.irrigation.limits.minimumIntervalMinutes ?? 180),
    day: String(profile?.irrigation.limits.maxPerDayMl ?? 400),
    start: profile?.lighting?.photoperiod.start ?? '06:00',
    end: profile?.lighting?.photoperiod.end ?? '22:00',
    brightness: String(profile?.lighting?.brightnessPercent ?? 80),
    tempMin: String(profile?.climate?.temperature.min ?? 18),
    tempMax: String(profile?.climate?.temperature.max ?? 28),
  });
  const [name, setName] = useState(existing?.name ?? '');
  const [key, setKey] = useState(existing?.key ?? '');
  const [values, setValues] = useState(fields(initial));
  const [validation, setValidation] = useState('');
  const save = useMutation({
    mutationFn: (profile: Profile) => {
      const { key: profileKey, ...definition } = profile;
      return existing
        ? api<Profile>(`/profiles/${encodeURIComponent(profileKey)}`, {
            method: 'PUT',
            body: json(definition),
          })
        : api<Profile>('/profiles', { method: 'POST', body: json(profile) });
    },
    onSuccess: async () => {
      await client.invalidateQueries({
        predicate: (query) =>
          ['settings', 'plants', 'plant', 'automation'].includes(String(query.queryKey[0])),
      });
      onClose();
    },
  });
  const numberField = (field: keyof typeof values, label: string, min: number, max?: number) => (
    <TextField
      key={field}
      required
      type="number"
      label={label}
      value={values[field]}
      onChange={(e) => setValues({ ...values, [field]: e.target.value })}
      slotProps={{
        htmlInput: {
          min,
          max,
          step: field === 'min' || field === 'max' || field.startsWith('temp') ? 'any' : 1,
        },
      }}
    />
  );
  return (
    <Dialog open onClose={save.isPending ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>{existing ? 'Pflanzenprofil bearbeiten' : 'Pflanzenprofil anlegen'}</DialogTitle>
      <DialogContent>
        <Box
          component="form"
          id="profile-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (save.isPending) return;
            const result = createProfileSchema.safeParse({
              key,
              name,
              irrigation: {
                moisture: { targetMin: Number(values.min), targetMax: Number(values.max) },
                limits: {
                  maxPerCycleMl: Number(values.cycle),
                  minimumIntervalMinutes: Number(values.pause),
                  maxPerDayMl: Number(values.day),
                },
              },
              ...(lightingEnabled
                ? {
                    lighting: {
                      photoperiod: { start: values.start, end: values.end },
                      brightnessPercent: Number(values.brightness),
                    },
                  }
                : {}),
              ...(climateEnabled
                ? {
                    climate: {
                      temperature: { min: Number(values.tempMin), max: Number(values.tempMax) },
                    },
                  }
                : {}),
            });
            if (!result.success) {
              setValidation(
                'Bitte die Werte prüfen: Minimum darf Maximum nicht überschreiten, Tageslimit muss mindestens die Vorgangsmenge sein und Lichtzeiten müssen verschieden sein.',
              );
              return;
            }
            if (!existing && profiles.some((profile) => profile.key === result.data.key)) {
              setValidation('Dieser Profilschlüssel ist bereits vergeben.');
              return;
            }
            setValidation('');
            save.mutate(result.data);
          }}
          sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2, pt: 1 }}
        >
          {existing && (
            <Typography variant="body2" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>
              Bewässerungsgrenzen gelten für künftige Vorgänge aller Pflanzen mit diesem Profil.
              Bestehende Lichtpläne bleiben unverändert.
            </Typography>
          )}
          {!existing && (
            <TextField
              select
              label="Vorlage"
              value={template}
              sx={{ gridColumn: '1 / -1' }}
              onChange={(e) => {
                setTemplate(e.target.value);
                const selected = profiles.find((profile) => profile.key === e.target.value);
                setValues(fields(selected));
                setLightingEnabled(Boolean(selected?.lighting));
                setClimateEnabled(Boolean(selected?.climate));
              }}
            >
              {profiles.map((profile) => (
                <MenuItem key={profile.key} value={profile.key}>
                  {profile.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          <TextField
            required
            label="Profilname"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!existing)
                setKey(
                  e.target.value
                    .toLowerCase()
                    .normalize('NFKD')
                    .replace(/[\u0300-\u036f]/g, '')
                    .replace(/[^a-z0-9_-]+/g, '-')
                    .replace(/^-+|-+$/g, '')
                    .slice(0, 64),
                );
            }}
            slotProps={{ htmlInput: { maxLength: 120 } }}
          />
          <TextField
            required
            label="Profilschlüssel"
            value={key}
            disabled={Boolean(existing)}
            onChange={(e) => setKey(e.target.value)}
            helperText={
              existing ? 'Bleibt für Pflanzenzuordnungen unverändert' : 'Eindeutig, z. B. basilikum'
            }
            slotProps={{ htmlInput: { pattern: '[a-zA-Z0-9_-]+', maxLength: 64 } }}
          />
          <Typography variant="subtitle2" sx={{ gridColumn: '1 / -1' }}>
            Bewässerung
          </Typography>
          {numberField('min', 'Bodenfeuchte min. (%)', 0, 100)}
          {numberField('max', 'Bodenfeuchte max. (%)', 0, 100)}
          {numberField('cycle', 'Maximal pro Vorgang (ml)', 1, 1000)}
          {numberField('day', 'Tageslimit (ml)', 1)}
          {numberField('pause', 'Mindestpause (Minuten)', 1)}
          <Typography variant="subtitle2" sx={{ gridColumn: '1 / -1' }}>
            Licht und Temperatur
          </Typography>
          <FormControlLabel
            control={
              <Switch
                checked={lightingEnabled}
                onChange={(e) => setLightingEnabled(e.target.checked)}
              />
            }
            label="Lichtwerte hinterlegen"
            sx={{ gridColumn: '1 / -1' }}
          />
          {lightingEnabled && (
            <>
              <TextField
                required
                type="time"
                label="Licht an"
                value={values.start}
                onChange={(e) => setValues({ ...values, start: e.target.value })}
                slotProps={{ inputLabel: { shrink: true } }}
              />
              <TextField
                required
                type="time"
                label="Licht aus"
                value={values.end}
                onChange={(e) => setValues({ ...values, end: e.target.value })}
                slotProps={{ inputLabel: { shrink: true } }}
              />
              {numberField('brightness', 'Helligkeit (%)', 0, 100)}
            </>
          )}
          <FormControlLabel
            control={
              <Switch
                checked={climateEnabled}
                onChange={(e) => setClimateEnabled(e.target.checked)}
              />
            }
            label="Temperaturgrenzen hinterlegen"
            sx={{ gridColumn: '1 / -1' }}
          />
          {climateEnabled && (
            <>
              {numberField('tempMin', 'Temperatur min. (°C)', -80, 120)}
              {numberField('tempMax', 'Temperatur max. (°C)', -80, 120)}
            </>
          )}
          {(validation || save.error) && (
            <Alert severity="error" sx={{ gridColumn: '1 / -1' }}>
              {validation || save.error?.message}
            </Alert>
          )}
        </Box>
      </DialogContent>
      <DialogActions sx={{ p: 2 }}>
        <Button onClick={onClose} disabled={save.isPending}>
          Abbrechen
        </Button>
        <Button type="submit" form="profile-form" variant="contained" disabled={save.isPending}>
          {save.isPending
            ? 'Wird gespeichert…'
            : existing
              ? 'Änderungen speichern'
              : 'Profil anlegen'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

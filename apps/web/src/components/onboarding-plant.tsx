'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createPlantSchema, type CreatePlant } from '@growboss/contracts';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { api, ApiError, json } from '@/lib/api';
import type { Node, Plant, Settings } from '@/lib/types';
import { QueryState } from './common';
import { NodeSetupButton } from './node-setup';

type Form = { name: string; species: string; profileKey: string; nodeId: string };
const fields = (plant?: Plant | null): Form => ({
  name: plant?.name ?? '',
  species: plant?.species ?? '',
  profileKey: plant?.profileKey ?? '',
  nodeId: plant?.nodeId ?? '',
});
type Attempt = { input: CreatePlant; previousIds: Set<string> };

export function OnboardingPlant({
  selected,
  onDone,
  onBack,
}: {
  selected: Plant | null;
  onDone: (plant: Plant | null) => void;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const plants = useQuery({ queryKey: ['plants'], queryFn: () => api<Plant[]>('/plants') });
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<Node[]>('/nodes') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const [choice, setChoice] = useState(selected?.id ?? '');
  const [form, setForm] = useState<Form>(fields(selected));
  const [validation, setValidation] = useState('');
  const initialized = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const chosen = plants.data?.find((plant) => plant.id === choice) ?? null;
  const ready = Boolean(plants.data && nodes.data && settings.data);
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    const initial = selected ?? plants.data?.[0];
    setChoice(initial?.id ?? 'new');
    setForm(
      initial
        ? fields(initial)
        : { ...fields(), profileKey: settings.data?.profiles[0]?.key ?? '' },
    );
  }, [ready, selected, plants.data, settings.data]);
  const choose = (id: string) => {
    setChoice(id);
    setForm(fields(plants.data?.find((plant) => plant.id === id)));
    if (id === 'new') setForm({ ...fields(), profileKey: settings.data?.profiles[0]?.key ?? '' });
    setValidation('');
  };
  const reconcile = async (pending: Attempt) => {
    const current = await api<Plant[]>('/plants');
    client.setQueryData(['plants'], current);
    return current.find(
      (plant) =>
        !pending.previousIds.has(plant.id) &&
        plant.name === pending.input.name &&
        plant.species === pending.input.species &&
        plant.profileKey === pending.input.profileKey &&
        plant.nodeId === (pending.input.nodeId ?? null),
    );
  };
  const save = useMutation({
    retry: false,
    mutationFn: async (input: CreatePlant) => {
      if (chosen) {
        const changed = Object.fromEntries(
          Object.entries(input).filter(([key, value]) => value !== chosen[key as keyof Plant]),
        );
        return Object.keys(changed).length
          ? api<Plant>(`/plants/${chosen.id}`, { method: 'PATCH', body: json(changed) })
          : chosen;
      }
      if (attempt.current) {
        const recovered = await reconcile(attempt.current);
        if (recovered) return recovered;
      }
      const current = await api<Plant[]>('/plants');
      attempt.current = { input, previousIds: new Set(current.map((plant) => plant.id)) };
      try {
        return await api<Plant>('/plants', { method: 'POST', body: json(input) });
      } catch (error) {
        const pending = attempt.current;
        try {
          const recovered = await reconcile(pending);
          if (recovered) return recovered;
        } catch {
          /* Keep the uncertain attempt so a retry reads before posting. */
        }
        if (error instanceof ApiError && error.status >= 400 && error.status < 500)
          attempt.current = null;
        throw error;
      }
    },
    onSuccess: (plant) => {
      attempt.current = null;
      client.setQueryData<Plant[]>(['plants'], (current = []) => [
        ...current.filter((item) => item.id !== plant.id),
        plant,
      ]);
      client.setQueryData(['plant', plant.id], plant);
      void client.invalidateQueries({ queryKey: ['nodes'] });
      onDone(plant);
    },
  });
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = createPlantSchema.safeParse({ ...form, nodeId: form.nodeId || null });
    if (!parsed.success) {
      setValidation('Bitte Name, Pflanzenart, Profil und Node prüfen.');
      return;
    }
    setValidation('');
    save.mutate(parsed.data);
  };
  const error = plants.error ?? nodes.error ?? settings.error;
  return (
    <Stack spacing={2.5}>
      <Typography variant="body2" color="text.secondary">
        Vorhandene Pflanze übernehmen oder eine neue anlegen.
      </Typography>
      <QueryState
        loading={!ready && !error}
        error={error}
        retry={() => {
          void plants.refetch();
          void nodes.refetch();
          void settings.refetch();
        }}
      />
      {!ready && (
        <Button onClick={onBack} sx={{ alignSelf: 'flex-start' }}>
          Zurück
        </Button>
      )}
      {ready && (
        <Box component="form" onSubmit={submit}>
          <Stack spacing={2.5}>
            {plants.data!.length > 0 && (
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                gap={1.5}
                alignItems={{ sm: 'center' }}
              >
                <TextField
                  select
                  label="Pflanze"
                  value={choice || plants.data![0].id}
                  onChange={(event) => choose(event.target.value)}
                  disabled={save.isPending}
                >
                  {plants.data!.map((plant) => (
                    <MenuItem key={plant.id} value={plant.id}>
                      {plant.name}
                    </MenuItem>
                  ))}
                  <MenuItem value="new">Neue Pflanze</MenuItem>
                </TextField>
                <Button
                  onClick={() => choose('new')}
                  disabled={save.isPending}
                  sx={{ whiteSpace: 'nowrap' }}
                >
                  Neue Pflanze
                </Button>
              </Stack>
            )}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                label="Name"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                disabled={save.isPending}
              />
              <TextField
                label="Pflanzenart"
                value={form.species}
                onChange={(event) => setForm({ ...form, species: event.target.value })}
                disabled={save.isPending}
              />
            </Stack>
            <Box sx={{ alignSelf: 'flex-start' }}>
              <NodeSetupButton
                onSelected={(node) => setForm((current) => ({ ...current, nodeId: node.id }))}
              />
            </Box>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                select
                label="Pflanzenprofil"
                value={form.profileKey}
                onChange={(event) => setForm({ ...form, profileKey: event.target.value })}
                disabled={save.isPending}
              >
                {settings.data!.profiles.map((profile) => (
                  <MenuItem key={profile.key} value={profile.key}>
                    {profile.name}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                label="Zugewiesener Node"
                value={form.nodeId}
                onChange={(event) => setForm({ ...form, nodeId: event.target.value })}
                disabled={save.isPending}
              >
                <MenuItem value="">Später verbinden</MenuItem>
                {nodes
                  .data!.filter(
                    (node) =>
                      (!node.plant || node.plant.id === chosen?.id) &&
                      !plants.data!.some(
                        (plant) => plant.id !== chosen?.id && plant.nodeId === node.id,
                      ),
                  )
                  .map((node) => (
                    <MenuItem key={node.id} value={node.id}>
                      {node.displayName} · {node.nodeKey}
                    </MenuItem>
                  ))}
              </TextField>
            </Stack>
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
                <Button onClick={() => onDone(null)} disabled={save.isPending}>
                  Weiter ohne Pflanze
                </Button>
                <Button type="submit" variant="contained" disabled={save.isPending}>
                  {save.isPending
                    ? 'Wird gespeichert…'
                    : chosen
                      ? 'Übernehmen & weiter'
                      : 'Speichern & weiter'}
                </Button>
              </Stack>
            </Stack>
          </Stack>
        </Box>
      )}
    </Stack>
  );
}

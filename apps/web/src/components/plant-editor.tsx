'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
} from '@mui/material';
import { createPlantSchema, type CreatePlant } from '@growboss/contracts';
import { api, json } from '@/lib/api';
import type { Node, Plant, Settings } from '@/lib/types';

export function PlantEditor({ plant, onClose }: { plant?: Plant; onClose: () => void }) {
  const client = useQueryClient();
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<Node[]>('/nodes') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const [form, setForm] = useState({
    name: plant?.name ?? '',
    species: plant?.species ?? '',
    profileKey: plant?.profileKey ?? 'tomato',
    nodeId: plant?.nodeId ?? '',
  });
  const [validation, setValidation] = useState('');
  const mutation = useMutation({
    mutationFn: (body: CreatePlant) =>
      api<Plant>(plant ? `/plants/${plant.id}` : '/plants', {
        method: plant ? 'PATCH' : 'POST',
        body: json(body),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['plants'] });
      void client.invalidateQueries({ queryKey: ['plant'] });
      void client.invalidateQueries({ queryKey: ['nodes'] });
      onClose();
    },
  });
  const submit = () => {
    const result = createPlantSchema.safeParse({ ...form, nodeId: form.nodeId || null });
    if (!result.success) {
      setValidation('Bitte Name, Pflanzenart, Profil und Node-Zuordnung prüfen.');
      return;
    }
    setValidation('');
    mutation.mutate(result.data);
  };
  return (
    <Dialog open onClose={mutation.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{plant ? 'Pflanze bearbeiten' : 'Pflanze anlegen'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} mt={1}>
          {(validation || mutation.error) && (
            <Alert severity="error">{validation || mutation.error?.message}</Alert>
          )}
          <TextField
            autoFocus
            label="Name"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
          <TextField
            label="Pflanzenart"
            value={form.species}
            onChange={(event) => setForm({ ...form, species: event.target.value })}
          />
          {settings.data && (
            <TextField
              select
              label="Pflanzenprofil"
              value={form.profileKey}
              onChange={(event) => setForm({ ...form, profileKey: event.target.value })}
            >
              {settings.data.profiles.map((profile) => (
                <MenuItem key={profile.key} value={profile.key}>
                  {profile.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          {settings.isError && (
            <Alert severity="error">
              Profile konnten nicht geladen werden. {settings.error.message}
            </Alert>
          )}
          <TextField
            select
            label="Zugewiesener Node"
            value={form.nodeId}
            onChange={(event) => setForm({ ...form, nodeId: event.target.value })}
            helperText="Ein Node kann jeweils einer Pflanze zugewiesen werden."
          >
            <MenuItem value="">Kein Node</MenuItem>
            {nodes.data
              ?.filter((node) => !node.plant || node.plant.id === plant?.id)
              .map((node) => (
                <MenuItem key={node.id} value={node.id}>
                  {node.displayName} ({node.nodeKey})
                </MenuItem>
              ))}
          </TextField>
          {nodes.isError && (
            <Alert severity="error">
              Nodes konnten nicht geladen werden. {nodes.error.message}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ p: 3 }}>
        <Button onClick={onClose} disabled={mutation.isPending}>
          Abbrechen
        </Button>
        <Button
          variant="contained"
          onClick={submit}
          disabled={mutation.isPending || !settings.data || !nodes.data}
        >
          {mutation.isPending ? 'Wird gespeichert…' : 'Speichern'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

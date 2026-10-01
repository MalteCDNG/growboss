'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DeleteOutline } from '@mui/icons-material';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import type { Profile } from '@growboss/contracts';
import { api } from '@/lib/api';

export function ProfileDelete({ profile }: { profile: Profile }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      api<void>(`/profiles/${encodeURIComponent(profile.key)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['settings'] });
      setOpen(false);
    },
  });
  if (profile.canDelete !== true)
    return (
      <Typography variant="caption" color="text.secondary">
        Standardprofil
      </Typography>
    );
  return (
    <>
      <Tooltip title="Profil löschen">
        <IconButton
          aria-label={`Profil ${profile.name} löschen`}
          color="error"
          onClick={() => {
            remove.reset();
            setOpen(true);
          }}
        >
          <DeleteOutline fontSize="small" />
        </IconButton>
      </Tooltip>
      <Dialog
        open={open}
        onClose={remove.isPending ? undefined : () => setOpen(false)}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>Profil löschen?</DialogTitle>
        <DialogContent>
          <Typography>
            {profile.name} wird aus der Profilauswahl entfernt. Zugeordnete Pflanzen müssen vorher
            auf ein anderes Profil wechseln.
          </Typography>
          {remove.error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {remove.error.message}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button disabled={remove.isPending} onClick={() => setOpen(false)}>
            Abbrechen
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? 'Wird gelöscht…' : 'Profil löschen'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

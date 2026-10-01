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
import { api, ApiError } from '@/lib/api';
import type { Node } from '@/lib/types';

export function NodeDeleteButton({ node }: { node: Node }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const blocked = Boolean(node.plant);
  const hint = node.plant
    ? `Zuerst die Zuordnung zu ${node.plant.name} unter „Pflanze bearbeiten“ aufheben.`
    : 'Node löschen';
  const remove = useMutation({
    retry: false,
    mutationFn: async () => {
      try {
        await api<void>(`/nodes/${node.id}`, { method: 'DELETE' });
      } catch (error) {
        // A lost response can leave an already removed resource in this browser.
        if (!(error instanceof ApiError && error.status === 404 && error.code === 'NODE_NOT_FOUND'))
          throw error;
      }
    },
    onSuccess: () => {
      setOpen(false);
      client.setQueryData<Node[]>(['nodes'], (current) =>
        current?.filter((item) => item.id !== node.id),
      );
      client.removeQueries({ queryKey: ['node-build', node.id] });
      client.removeQueries({
        predicate: (query) =>
          query.queryKey[0] === 'firmware-build' &&
          (query.state.data as { nodeId?: string } | undefined)?.nodeId === node.id,
      });
      void client.invalidateQueries({ queryKey: ['nodes'] });
      void client.invalidateQueries({ queryKey: ['plants'] });
      void client.invalidateQueries({ queryKey: ['node-setup'] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409)
        void client.invalidateQueries({ queryKey: ['nodes'] });
    },
  });
  const close = () => {
    if (!remove.isPending) setOpen(false);
  };
  return (
    <>
      <Tooltip title={hint}>
        <span tabIndex={blocked ? 0 : undefined} aria-label={blocked ? hint : undefined}>
          <IconButton
            aria-label="Node löschen"
            disabled={blocked}
            onClick={() => {
              remove.reset();
              setOpen(true);
            }}
            sx={{ width: 44, height: 44 }}
          >
            <DeleteOutline sx={{ fontSize: 22 }} />
          </IconButton>
        </span>
      </Tooltip>
      <Dialog
        open={open}
        onClose={close}
        disableEscapeKeyDown={remove.isPending}
        maxWidth="xs"
        fullWidth
        aria-labelledby={`delete-node-${node.id}`}
      >
        <DialogTitle id={`delete-node-${node.id}`}>Node löschen?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            „{node.displayName}“ ({node.nodeKey}) endgültig aus der Übersicht entfernen? Der
            MQTT-Zugang wird widerrufen und die Firmwarelinks entfallen.
          </Typography>
          <Typography variant="body2" color="text.secondary" mt={1.5}>
            Messwerte und Verlauf bleiben gespeichert. Diese Aktion kann nicht rückgängig gemacht
            werden.
          </Typography>
          {blocked && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              {hint}
            </Alert>
          )}
          {remove.error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {remove.error instanceof ApiError && remove.error.code === 'CONFLICT'
                ? 'Der Node wurde zwischenzeitlich geändert. Bitte die Ansicht erneut laden.'
                : remove.error.message}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2, gap: 1, flexWrap: 'wrap' }}>
          <Button onClick={close} disabled={remove.isPending}>
            Abbrechen
          </Button>
          <Button
            variant="contained"
            color="error"
            disabled={blocked || remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? 'Wird gelöscht…' : 'Node endgültig löschen'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

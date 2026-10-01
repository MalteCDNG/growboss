'use client';

import { useState } from 'react';
import { createAutomationRuleSchema, type CreateAutomationRule } from '@growboss/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Add, DeleteOutline, EditOutlined } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { api, json } from '@/lib/api';
import type { Automation } from '@/lib/types';
import { QueryState } from './common';

function RuleEditor({
  plantId,
  rule,
  onClose,
}: {
  plantId: string;
  rule?: Automation;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState(rule?.name ?? 'Bei trockenem Boden bewässern');
  const [enabled, setEnabled] = useState(rule?.enabled ?? false);
  const [threshold, setThreshold] = useState(String(rule?.condition.threshold ?? 35));
  const [amount, setAmount] = useState(String(rule?.action.amountMl ?? 150));
  const [cooldown, setCooldown] = useState(String((rule?.cooldownSeconds ?? 10800) / 60));
  const [validation, setValidation] = useState('');
  const mutation = useMutation({
    mutationFn: (body: CreateAutomationRule) =>
      api<Automation>(
        rule ? `/automation-rules/${rule.id}` : `/plants/${plantId}/automation-rules`,
        { method: rule ? 'PATCH' : 'POST', body: json(body) },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['automation', plantId] });
      onClose();
    },
  });
  const submit = () => {
    const parsed = createAutomationRuleSchema.safeParse({
      module: 'irrigation',
      name,
      enabled,
      condition: { measurement: 'soil_moisture', operator: 'lt', threshold: Number(threshold) },
      action: { type: 'irrigation.dispense', amountMl: Number(amount) },
      cooldownSeconds: Number(cooldown) * 60,
    });
    if (!parsed.success) {
      setValidation(
        'Bitte Name, Bodenfeuchte (0–100 %), Menge (1–1000 ml) und eine Bewässerungspause von 1 bis 10080 Minuten prüfen.',
      );
      return;
    }
    setValidation('');
    mutation.mutate(parsed.data);
  };
  return (
    <Dialog open onClose={mutation.isPending ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>{rule ? 'Automation bearbeiten' : 'Automation anlegen'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} mt={1}>
          <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            type="number"
            label="Wenn Bodenfeuchte unter (%)"
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            slotProps={{ htmlInput: { min: 0, max: 100 } }}
          />
          <TextField
            type="number"
            label="Dann bewässern mit (ml)"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            slotProps={{ htmlInput: { min: 1, max: 1000, step: 1 } }}
          />
          <TextField
            type="number"
            label="Bewässerungspause (Minuten)"
            value={cooldown}
            onChange={(e) => setCooldown(e.target.value)}
            slotProps={{ htmlInput: { min: 1, max: 10080 } }}
          />
          <FormControlLabel
            control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />}
            label="Automation aktiviert"
          />
          <Alert severity="info">
            Die Sicherheitsgrenzen des Pflanzenprofils, Tankstatus und Node-Verbindung gelten
            zusätzlich zu dieser Regel.
          </Alert>
          {(validation || mutation.error) && (
            <Alert severity="error">{validation || mutation.error?.message}</Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ p: 3 }}>
        <Button onClick={onClose} disabled={mutation.isPending}>
          Abbrechen
        </Button>
        <Button variant="contained" onClick={submit} disabled={mutation.isPending}>
          Speichern
        </Button>
      </DialogActions>
    </Dialog>
  );
}
export function Automations({ plantId }: { plantId: string }) {
  const client = useQueryClient();
  const [editor, setEditor] = useState<Automation | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Automation | null>(null);
  const rules = useQuery({
    queryKey: ['automation', plantId],
    queryFn: () => api<Automation[]>(`/plants/${plantId}/automation-rules`),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/automation-rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['automation', plantId] });
      setDeleting(null);
    },
  });
  const toggle = useMutation({
    mutationFn: (rule: Automation) =>
      api<Automation>(`/automation-rules/${rule.id}`, {
        method: 'PATCH',
        body: json({ enabled: !rule.enabled }),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['automation', plantId] });
    },
  });
  return (
    <Card>
      <CardContent sx={{ p: 3 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2}>
          <Box>
            <Typography variant="h6">Automationen</Typography>
            <Typography variant="body2" color="text.secondary">
              Bewässerung nach Bodenfeuchte, mit klaren Grenzen.
            </Typography>
          </Box>
          <Button startIcon={<Add />} onClick={() => setEditor('new')}>
            Regel anlegen
          </Button>
        </Stack>
        <QueryState
          loading={rules.isPending}
          error={rules.error}
          retry={() => {
            void rules.refetch();
          }}
        />
        {toggle.error && <Alert severity="error">{toggle.error.message}</Alert>}
        {rules.data?.length === 0 && (
          <Typography variant="body2" color="text.secondary" py={2}>
            Noch keine Automationen. Lege eine Regel für diese Pflanze an.
          </Typography>
        )}
        {rules.data?.map((rule) => (
          <Stack
            key={rule.id}
            direction={{ xs: 'column', sm: 'row' }}
            alignItems={{ sm: 'center' }}
            justifyContent="space-between"
            gap={1}
            sx={{ borderTop: 1, borderColor: 'divider', py: 2 }}
          >
            <Box>
              <Typography variant="body2" fontWeight={700}>
                {rule.name}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Bodenfeuchte &lt; {rule.condition.threshold} % → {rule.action.amountMl} ml · Pause{' '}
                {rule.cooldownSeconds / 60} min
              </Typography>
            </Box>
            <Stack direction="row" alignItems="center" spacing={0.5}>
              <Chip
                label={rule.enabled ? 'Aktiv' : 'Pausiert'}
                size="small"
                color={rule.enabled ? 'success' : 'default'}
                variant="outlined"
              />
              <Switch
                checked={rule.enabled}
                onChange={() => toggle.mutate(rule)}
                disabled={toggle.isPending}
                inputProps={{ 'aria-label': `${rule.name} aktivieren` }}
              />
              <IconButton aria-label={`${rule.name} bearbeiten`} onClick={() => setEditor(rule)}>
                <EditOutlined fontSize="small" />
              </IconButton>
              <IconButton aria-label={`${rule.name} löschen`} onClick={() => setDeleting(rule)}>
                <DeleteOutline fontSize="small" />
              </IconButton>
            </Stack>
          </Stack>
        ))}
      </CardContent>
      {editor && (
        <RuleEditor
          plantId={plantId}
          rule={editor === 'new' ? undefined : editor}
          onClose={() => setEditor(null)}
        />
      )}
      <Dialog
        open={Boolean(deleting)}
        onClose={remove.isPending ? undefined : () => setDeleting(null)}
      >
        <DialogTitle>Automation löschen?</DialogTitle>
        <DialogContent>
          <Typography>{deleting?.name} wird dauerhaft entfernt.</Typography>
          {remove.error && <Alert severity="error">{remove.error.message}</Alert>}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setDeleting(null)} disabled={remove.isPending}>
            Abbrechen
          </Button>
          <Button
            color="error"
            onClick={() => deleting && remove.mutate(deleting.id)}
            disabled={remove.isPending}
          >
            Löschen
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExpandMore, HubOutlined } from '@mui/icons-material';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { api, dateTime, json } from '@/lib/api';
import { deviceLabel } from '@/lib/devices';
import type { Device, Node } from '@/lib/types';
import { Empty, PageTitle, QueryState, StatusChip } from './common';
import { NodeRenameButton, NodeSetupButton } from './node-setup';
import { NodeDeleteButton } from './node-delete';
import { motion } from './motion';

function DeviceControl({ device }: { device: Device }) {
  const client = useQueryClient();
  const [calibration, setCalibration] = useState(
    String(device.metadata.calibrationMlPerSecond ?? ''),
  );
  const [validation, setValidation] = useState('');
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<Device>(`/devices/${device.id}`, { method: 'PATCH', body: json(body) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['nodes'] });
    },
  });
  const calibrate = () => {
    const value = Number(calibration);
    if (!Number.isFinite(value) || value <= 0 || value > 100) {
      setValidation('Kalibrierung muss zwischen 0 und 100 ml/s liegen.');
      return;
    }
    setValidation('');
    save.mutate({ calibrationMlPerSecond: value });
  };
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 2, mt: 2 }}>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        alignItems={{ sm: 'center' }}
        justifyContent="space-between"
      >
        <Box>
          <Typography variant="body2" fontWeight={600}>
            {device.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {device.deviceKey} · {deviceLabel(device.type)} ·{' '}
            {device.category === 'ACTUATOR' ? 'Aktor' : 'Sensor'}
          </Typography>
        </Box>
        <FormControlLabel
          label="Aktiviert"
          control={
            <Switch
              checked={device.enabled}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ enabled: e.target.checked })}
            />
          }
        />
      </Stack>
      {device.type.includes('pump') && (
        <Stack direction="row" spacing={1} mt={1}>
          <TextField
            type="number"
            label="Pumpenkalibrierung (ml/s)"
            value={calibration}
            onChange={(e) => setCalibration(e.target.value)}
            slotProps={{ htmlInput: { min: 0.001, max: 100, step: 0.1 } }}
          />
          <Button onClick={calibrate} disabled={save.isPending}>
            Speichern
          </Button>
        </Stack>
      )}
      {(validation || save.error) && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {validation || save.error?.message}
        </Alert>
      )}
      {save.isSuccess && (
        <Typography variant="caption" color="success.main">
          Geräteeinstellung gespeichert.
        </Typography>
      )}
    </Box>
  );
}
export function Nodes() {
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<Node[]>('/nodes') });
  return (
    <>
      <PageTitle title="Verbundene Nodes" action={<NodeSetupButton />} />
      <QueryState
        loading={nodes.isPending}
        error={nodes.error}
        retry={() => {
          void nodes.refetch();
        }}
      />
      {nodes.data?.length === 0 && (
        <Empty
          title="Noch kein Node entdeckt"
          description="Konfiguriere einen ESP32. Nach dem Flashen meldet er sich automatisch."
        />
      )}
      {nodes.data?.map((node, index) => (
        <Card
          key={node.id}
          className="gb-reveal"
          style={{ animationDelay: motion.stagger(index) }}
          sx={{ mb: 2 }}
        >
          <CardContent sx={{ p: 3 }}>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              justifyContent="space-between"
              alignItems={{ sm: 'center' }}
              gap={2}
              sx={{ flexWrap: 'wrap' }}
            >
              <Stack direction="row" spacing={2} alignItems="center">
                <Box
                  sx={{
                    display: 'grid',
                    placeItems: 'center',
                    width: 48,
                    height: 48,
                    borderRadius: 3,
                    bgcolor: '#edf3e9',
                    color: 'primary.main',
                  }}
                >
                  <HubOutlined />
                </Box>
                <Box>
                  <Typography variant="h6">{node.displayName}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {node.nodeKey} · Firmware {node.firmwareVersion ?? 'Unbekannt'}
                  </Typography>
                </Box>
              </Stack>
              <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
                <StatusChip status={node.status} />
                <NodeRenameButton node={node} />
                <NodeSetupButton existingNode={node} />
                <NodeDeleteButton node={node} />
              </Stack>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3} mt={2}>
              <Typography variant="body2" color="text.secondary">
                Letzter Kontakt: {dateTime(node.lastSeenAt)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Pflanze:{' '}
                {node.plant ? (
                  <Link href={`/plants/${node.plant.id}`}>{node.plant.name}</Link>
                ) : (
                  'Nicht zugewiesen'
                )}
              </Typography>
            </Stack>
            <Stack direction="row" flexWrap="wrap" gap={1} mt={2}>
              {node.capabilities.map((capability) => (
                <Chip
                  key={capability}
                  label={deviceLabel(capability)}
                  size="small"
                  variant="outlined"
                />
              ))}
            </Stack>
            <Accordion disableGutters elevation={0} sx={{ mt: 2, '&:before': { display: 'none' } }}>
              <AccordionSummary expandIcon={<ExpandMore />}>
                <Typography variant="body2" fontWeight={600}>
                  Geräte & Kalibrierung ({node.devices.length})
                </Typography>
              </AccordionSummary>
              <AccordionDetails>
                <Alert severity="info">
                  Neu entdeckte Aktoren müssen vor der ersten Nutzung freigegeben und Pumpen
                  kalibriert werden.
                </Alert>
                {node.devices.map((device) => (
                  <DeviceControl key={device.id} device={device} />
                ))}
              </AccordionDetails>
            </Accordion>
          </CardContent>
        </Card>
      ))}
    </>
  );
}

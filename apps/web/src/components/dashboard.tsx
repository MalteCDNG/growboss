'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Add, ArrowForward, Circle, SpaOutlined } from '@mui/icons-material';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { api } from '@/lib/api';
import { latest } from '@/lib/readings';
import {
  measurementAge,
  moistureAttention,
  readingIsStale,
  sensorFreshnessSeconds,
} from '@/lib/plant-presentation';
import type { Plant, Settings } from '@/lib/types';
import { QueryState } from './common';
import { PlantGrid } from './plant-grid';
import { PlantEditor } from './plant-editor';

function summarizeReadings(plants: Plant[], freshnessSeconds: number | undefined) {
  let current = plants.length > 0 && freshnessSeconds !== undefined;
  let oldestTimestamp: string | null = null;

  for (const plant of plants) {
    if (plant.node?.status !== 'ONLINE') current = false;
    for (const measurement of ['soil_moisture', 'temperature']) {
      const reading = latest(plant, measurement);
      if (!reading) {
        current = false;
        continue;
      }
      if (readingIsStale(reading, freshnessSeconds)) current = false;
      if (oldestTimestamp === null || reading.timestamp < oldestTimestamp) {
        oldestTimestamp = reading.timestamp;
      }
    }
  }
  return { current, oldestTimestamp };
}

export function Dashboard() {
  const [editorOpen, setEditorOpen] = useState(false);
  const plants = useQuery({ queryKey: ['plants'], queryFn: () => api<Plant[]>('/plants') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const freshnessSeconds = sensorFreshnessSeconds(settings.data);
  const profileFor = (plant: Plant) =>
    settings.data?.profiles.find((profile) => profile.key === plant.profileKey);
  const attention =
    plants.data?.flatMap((plant) => {
      const status = moistureAttention(plant, profileFor(plant), freshnessSeconds);
      return status ? [{ plant, status }] : [];
    }) ?? [];
  const { current, oldestTimestamp } = summarizeReadings(plants.data ?? [], freshnessSeconds);

  return (
    <>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
        gap={2}
        sx={{ mb: 3 }}
      >
        <Typography
          component="h1"
          sx={{
            fontSize: { xs: 34, sm: 44, lg: 48 },
            fontWeight: 700,
            letterSpacing: '-.035em',
            lineHeight: 1.2,
            color: 'primary.dark',
          }}
        >
          Mein Garten
        </Typography>
        <Button
          startIcon={<Add />}
          variant="contained"
          onClick={() => setEditorOpen(true)}
          sx={{ minHeight: 52, px: 2.5, borderRadius: '8px', fontSize: 16 }}
        >
          Pflanze hinzufügen
        </Button>
      </Stack>
      <QueryState
        loading={plants.isPending}
        error={plants.error}
        retry={() => {
          void plants.refetch();
        }}
      />
      {plants.data?.length === 0 && (
        <Typography color="text.secondary" py={4}>
          Noch keine Pflanzen
        </Typography>
      )}
      {plants.data && plants.data.length > 0 && (
        <>
          {attention.length > 0 && (
            <Box
              sx={{
                display: 'flex',
                flexDirection: { xs: 'column', sm: 'row' },
                alignItems: { xs: 'flex-start', sm: 'center' },
                justifyContent: 'space-between',
                gap: 1,
                border: 1,
                borderColor: '#efd7ad',
                bgcolor: '#fff6e5',
                color: 'warning.main',
                borderRadius: '8px',
                px: 2.5,
                py: 1,
                mb: 2.5,
              }}
            >
              <Stack direction="row" alignItems="center" gap={1.5}>
                <SpaOutlined aria-hidden sx={{ fontSize: 28, flexShrink: 0 }} />
                <Typography sx={{ fontSize: 16, fontWeight: 600 }}>
                  {attention[0].plant.name}: Boden {attention[0].status.toLocaleLowerCase('de-DE')}
                  {attention.length > 1 ? ` · +${attention.length - 1}` : ''}
                </Typography>
              </Stack>
              <Button
                component={Link}
                href={`/plants/${attention[0].plant.id}`}
                color="warning"
                endIcon={<ArrowForward />}
                sx={{ whiteSpace: 'nowrap', fontSize: 15, flexShrink: 0 }}
              >
                Pflanze ansehen
              </Button>
            </Box>
          )}
          <PlantGrid
            plants={plants.data}
            profiles={settings.data?.profiles}
            freshnessSeconds={freshnessSeconds}
          />
          <Stack direction="row" justifyContent="flex-end" alignItems="center" gap={1} mt={2}>
            <Circle
              aria-hidden
              sx={{ fontSize: 9, color: current ? 'success.main' : 'warning.main' }}
            />
            <Typography variant="caption" color="text.secondary">
              {oldestTimestamp
                ? `${current ? 'Messwerte' : 'Letzte Messwerte'} ${measurementAge(oldestTimestamp)}${current ? ' aktualisiert' : ''}`
                : 'Keine Messwerte'}
            </Typography>
          </Stack>
          {settings.isError && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              Messwertalter nicht geprüft
            </Alert>
          )}
        </>
      )}
      {editorOpen && <PlantEditor onClose={() => setEditorOpen(false)} />}
    </>
  );
}

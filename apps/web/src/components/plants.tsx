'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Add } from '@mui/icons-material';
import { Button } from '@mui/material';
import { api } from '@/lib/api';
import { sensorFreshnessSeconds } from '@/lib/plant-presentation';
import type { Plant, Settings } from '@/lib/types';
import { Empty, PageTitle, QueryState } from './common';
import { PlantGrid } from './plant-grid';
import { PlantEditor } from './plant-editor';

export function Plants() {
  const [open, setOpen] = useState(false);
  const plants = useQuery({ queryKey: ['plants'], queryFn: () => api<Plant[]>('/plants') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  return (
    <>
      <PageTitle
        title="Deine Pflanzen"
        action={
          <Button startIcon={<Add />} variant="contained" onClick={() => setOpen(true)}>
            Pflanze anlegen
          </Button>
        }
      />
      <QueryState
        loading={plants.isPending}
        error={plants.error}
        retry={() => {
          void plants.refetch();
        }}
      />
      {plants.data &&
        (plants.data.length ? (
          <PlantGrid
            plants={plants.data}
            profiles={settings.data?.profiles}
            freshnessSeconds={sensorFreshnessSeconds(settings.data)}
          />
        ) : (
          <Empty
            title="Noch keine Pflanzen"
            description="Verbinde deinen Node und lege hier deine erste Pflanze an."
            action={
              <Button onClick={() => setOpen(true)} variant="contained">
                Pflanze anlegen
              </Button>
            }
          />
        ))}
      {open && <PlantEditor onClose={() => setOpen(false)} />}
    </>
  );
}

'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Add } from '@mui/icons-material';
import { Box, Button } from '@mui/material';
import { api } from '@/lib/api';
import type { Plant } from '@/lib/types';
import { Empty, PageTitle, QueryState } from './common';
import { PlantCard } from './plant-card';
import { PlantEditor } from './plant-editor';

export function Plants() {
  const [open, setOpen] = useState(false);
  const plants = useQuery({ queryKey: ['plants'], queryFn: () => api<Plant[]>('/plants') });
  return (
    <>
      <PageTitle
        title="Deine Pflanzen"
        description="Jede Pflanze hat ihren Platz, ihre Messwerte und ihre eigenen Regeln."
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
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', xl: 'repeat(3, 1fr)' },
              gap: 2,
            }}
          >
            {plants.data.map((plant) => (
              <PlantCard key={plant.id} plant={plant} />
            ))}
          </Box>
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

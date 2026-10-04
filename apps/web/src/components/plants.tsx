'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Add } from '@mui/icons-material';
import { Box, Button } from '@mui/material';
import { api } from '@/lib/api';
import type { Plant, Settings } from '@/lib/types';
import { Empty, PageTitle, QueryState } from './common';
import { PlantCard } from './plant-card';
import { PlantEditor } from './plant-editor';
import { motion } from './motion';

export function Plants() {
  const [open, setOpen] = useState(false);
  const plants = useQuery({ queryKey: ['plants'], queryFn: () => api<Plant[]>('/plants') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const threshold = settings.data?.safety.sensorFreshnessSeconds;
  const freshnessSeconds = typeof threshold === 'number' && threshold > 0 ? threshold : undefined;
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
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: {
                xs: 'minmax(0, 1fr)',
                sm: 'repeat(2, minmax(0, 1fr))',
                lg: 'repeat(3, minmax(0, 1fr))',
              },
              gap: 2.5,
            }}
          >
            {plants.data.map((plant, index) => (
              <Box
                key={plant.id}
                className="gb-reveal"
                style={{ animationDelay: motion.stagger(index) }}
              >
                <PlantCard
                  plant={plant}
                  profile={settings.data?.profiles.find(
                    (profile) => profile.key === plant.profileKey,
                  )}
                  freshnessSeconds={freshnessSeconds}
                  priority={index < 3}
                />
              </Box>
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

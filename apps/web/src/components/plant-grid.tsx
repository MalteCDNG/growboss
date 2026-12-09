import { Box } from '@mui/material';
import type { Plant, Profile } from '@/lib/types';
import { motion } from './motion';
import { PlantCard } from './plant-card';

type Props = {
  plants: Plant[];
  profiles?: Profile[];
  freshnessSeconds?: number;
};

export function PlantGrid({ plants, profiles, freshnessSeconds }: Props) {
  return (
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
      {plants.map((plant, index) => (
        <Box key={plant.id} className="gb-reveal" style={{ animationDelay: motion.stagger(index) }}>
          <PlantCard
            plant={plant}
            profile={profiles?.find((profile) => profile.key === plant.profileKey)}
            freshnessSeconds={freshnessSeconds}
            priority={index < 3}
          />
        </Box>
      ))}
    </Box>
  );
}

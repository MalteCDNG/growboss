'use client';

import Link from 'next/link';
import {
  ArrowForward,
  LocalFloristOutlined,
  ThermostatOutlined,
  WaterDropOutlined,
  WbSunnyOutlined,
} from '@mui/icons-material';
import { Box, Card, CardActionArea, CardContent, Divider, Stack, Typography } from '@mui/material';
import type { Plant } from '@/lib/types';
import { dateTime } from '@/lib/api';
import { value } from '@/lib/readings';
import { StatusChip } from './common';

export function PlantCard({ plant }: { plant: Plant }) {
  return (
    <Card>
      <CardActionArea
        component={Link}
        href={`/plants/${plant.id}`}
        aria-label={`${plant.name} öffnen`}
      >
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center">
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
              <LocalFloristOutlined sx={{ fontSize: 28 }} />
            </Box>
            <StatusChip status={plant.node?.status ?? 'UNKNOWN'} />
          </Stack>
          <Typography variant="h6" sx={{ mt: 2.5 }}>
            {plant.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {plant.species} · {plant.node?.nodeKey ?? 'Ohne Node'}
          </Typography>
          <Stack direction="row" spacing={3} mt={3}>
            <Box>
              <Stack direction="row" spacing={0.7} alignItems="center">
                <WaterDropOutlined sx={{ fontSize: 17, color: 'primary.main' }} />
                <Typography variant="caption" color="text.secondary">
                  Bodenfeuchte
                </Typography>
              </Stack>
              <Typography fontWeight={700} fontSize={22} mt={0.5}>
                {value(plant, 'soil_moisture')}
              </Typography>
            </Box>
            <Box>
              <Stack direction="row" spacing={0.7} alignItems="center">
                <ThermostatOutlined sx={{ fontSize: 17, color: 'secondary.main' }} />
                <Typography variant="caption" color="text.secondary">
                  Temperatur
                </Typography>
              </Stack>
              <Typography fontWeight={700} fontSize={22} mt={0.5}>
                {value(plant, 'temperature')}
              </Typography>
            </Box>
          </Stack>
          <Divider sx={{ my: 2 }} />
          <Stack direction="row" justifyContent="space-between" alignItems="center">
            <Stack direction="row" spacing={0.7} alignItems="center">
              <WbSunnyOutlined sx={{ fontSize: 16, color: 'text.secondary' }} />
              <Typography variant="caption" color="text.secondary">
                {plant.lightState?.confirmedAt === null
                  ? 'Lichtstatus unbestätigt'
                  : plant.lightState
                    ? plant.lightState.on
                      ? `Licht an · ${plant.lightState.brightnessPercent} %`
                      : 'Licht aus'
                    : 'Licht noch nicht gemeldet'}
              </Typography>
            </Stack>
            <ArrowForward sx={{ fontSize: 18, color: 'primary.main' }} />
          </Stack>
          {plant.node?.status !== 'ONLINE' && (
            <Typography variant="caption" color="warning.main" display="block" mt={1}>
              Letzter Kontakt: {dateTime(plant.node?.lastSeenAt)}
            </Typography>
          )}
        </CardContent>
      </CardActionArea>
    </Card>
  );
}

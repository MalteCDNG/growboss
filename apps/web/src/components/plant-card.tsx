'use client';

import Image from 'next/image';
import Link from 'next/link';
import { ArrowForward, Circle, WarningAmberRounded } from '@mui/icons-material';
import { Box, Card, CardActionArea, CardContent, Divider, Stack, Typography } from '@mui/material';
import type { Plant, Profile, Reading } from '@/lib/types';
import { latest, value } from '@/lib/readings';
import {
  measurementTime,
  moistureAttention,
  plantImage,
  readingIsStale,
} from '@/lib/plant-presentation';

const statusLabels = {
  ONLINE: 'Online',
  OFFLINE: 'Offline',
  DEGRADED: 'Eingeschränkt',
  UNKNOWN: 'Unbekannt',
} as const;

export function PlantCard({
  plant,
  profile,
  freshnessSeconds,
  priority = false,
}: {
  plant: Plant;
  profile?: Profile;
  freshnessSeconds?: number;
  priority?: boolean;
}) {
  const soil = latest(plant, 'soil_moisture');
  const temperature = latest(plant, 'temperature');
  const online = plant.node?.status === 'ONLINE';
  const status = plant.node?.status ?? 'UNKNOWN';
  const attention = moistureAttention(plant, profile, freshnessSeconds);
  const soilStale = readingIsStale(soil, freshnessSeconds);
  const temperatureStale = readingIsStale(temperature, freshnessSeconds);
  const image = plantImage(plant);
  const target = profile?.irrigation.moisture;
  const soilPercent = soil ? Math.max(0, Math.min(100, soil.value)) : 0;
  const light = !plant.lightState
    ? '—'
    : !online
      ? 'Unbekannt'
      : !plant.lightState.confirmedAt
        ? 'Unbestätigt'
        : plant.lightState.on
          ? `An · ${plant.lightState.brightnessPercent} %`
          : 'Aus';
  const measurementLabel = (reading?: Reading) =>
    reading && (readingIsStale(reading, freshnessSeconds) || !online)
      ? `${readingIsStale(reading, freshnessSeconds) ? 'Veraltet · ' : 'Letzte Messung '}${measurementTime(reading.timestamp)}`
      : null;
  const soilColor = !online || soilStale ? '#96a59c' : attention ? 'warning.main' : 'primary.light';

  return (
    <Card
      component="article"
      className="gb-interactive-card"
      sx={{
        height: '100%',
        borderRadius: '16px',
        borderColor: attention ? '#edc588' : 'divider',
        '&:hover': { borderColor: attention ? 'warning.main' : '#b9cec0' },
      }}
    >
      <CardActionArea
        component={Link}
        href={`/plants/${plant.id}`}
        aria-label={`${plant.name} öffnen`}
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          height: '100%',
          '&.Mui-focusVisible': { outline: '3px solid #0c4c36', outlineOffset: -3 },
          '& .MuiCardActionArea-focusHighlight': { opacity: '0 !important' },
        }}
      >
        <Box
          sx={{
            m: 1,
            mb: 0,
            aspectRatio: '1.7',
            position: 'relative',
            overflow: 'hidden',
            borderRadius: '11px',
            bgcolor: '#e8dfd3',
          }}
        >
          <Image
            src={image.src}
            alt={image.alt}
            fill
            priority={priority}
            sizes="(max-width: 599px) calc(100vw - 56px), (max-width: 1199px) 45vw, 420px"
            style={{ objectFit: 'cover' }}
          />
        </Box>
        <CardContent sx={{ p: { xs: 2.5, md: 3 }, flex: 1, '&:last-child': { pb: 3 } }}>
          <Typography component="h2" sx={{ fontSize: 25, lineHeight: 1.25, fontWeight: 700 }}>
            {plant.name}
          </Typography>
          <Stack direction="row" alignItems="center" gap={1} mt={0.75}>
            <Circle
              aria-hidden
              sx={{
                fontSize: 10,
                color: online
                  ? 'success.main'
                  : status === 'OFFLINE'
                    ? 'error.main'
                    : 'warning.main',
              }}
            />
            <Typography component="span" sx={{ fontSize: 14, color: 'text.secondary' }}>
              {plant.node?.nodeKey ?? 'Ohne Node'} ·{' '}
              <Box component="span" sx={{ color: online ? 'inherit' : 'warning.main' }}>
                {statusLabels[status]}
              </Box>
            </Typography>
          </Stack>
          <Box mt={3}>
            <Typography sx={{ fontSize: 15, color: 'text.secondary' }}>Bodenfeuchte</Typography>
            <Stack
              direction="row"
              justifyContent="space-between"
              alignItems="baseline"
              gap={1}
              flexWrap="wrap"
              mt={0.25}
            >
              <Typography
                sx={{
                  fontSize: 36,
                  fontWeight: 700,
                  lineHeight: 1.2,
                  color:
                    !online || soilStale
                      ? 'text.secondary'
                      : attention
                        ? 'warning.main'
                        : 'text.primary',
                }}
              >
                {value(plant, 'soil_moisture')}
              </Typography>
              {target && (
                <Typography sx={{ fontSize: 14, color: 'text.secondary', whiteSpace: 'nowrap' }}>
                  Ziel {target.targetMin}–{target.targetMax} %
                </Typography>
              )}
            </Stack>
            <Box
              role={soil ? 'meter' : undefined}
              aria-label={`${plant.name}: Bodenfeuchte`}
              aria-valuemin={soil ? 0 : undefined}
              aria-valuemax={soil ? 100 : undefined}
              aria-valuenow={soil?.value}
              aria-valuetext={
                soil
                  ? `${value(plant, 'soil_moisture')}${target ? `, Ziel ${target.targetMin} bis ${target.targetMax} %` : ''}`
                  : undefined
              }
              sx={{
                height: 16,
                mt: 1,
                borderRadius: '8px',
                bgcolor: '#e7ede8',
                position: 'relative',
              }}
            >
              {target && (
                <Box
                  sx={{
                    position: 'absolute',
                    left: `${target.targetMin}%`,
                    width: `${target.targetMax - target.targetMin}%`,
                    height: '100%',
                    bgcolor: '#c7d8ce',
                  }}
                />
              )}
              {soil && (
                <>
                  <Box
                    sx={{
                      position: 'absolute',
                      width: `${soilPercent}%`,
                      height: '100%',
                      borderRadius: '8px',
                      bgcolor: soilColor,
                      opacity: 0.75,
                      transition: 'width 420ms var(--gb-ease)',
                    }}
                  />
                  <Box
                    sx={{
                      position: 'absolute',
                      left: `clamp(2px, ${soilPercent}%, calc(100% - 2px))`,
                      width: 4,
                      top: -3,
                      bottom: -3,
                      borderRadius: '2px',
                      bgcolor: soilColor,
                      transform: 'translateX(-50%)',
                      transition: 'left 420ms var(--gb-ease)',
                    }}
                  />
                </>
              )}
            </Box>
            <Stack direction="row" alignItems="center" gap={0.75} sx={{ minHeight: 32, pt: 0.5 }}>
              {attention && (
                <WarningAmberRounded aria-hidden sx={{ fontSize: 18, color: 'warning.main' }} />
              )}
              <Typography sx={{ fontSize: 14, color: 'warning.main' }}>
                {measurementLabel(soil) ?? attention}
              </Typography>
            </Stack>
          </Box>
          <Divider sx={{ mb: 2.5, mt: 1.5 }} />
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography sx={{ fontSize: 15, color: 'text.secondary' }}>Temperatur</Typography>
              <Typography
                sx={{
                  fontSize: 25,
                  fontWeight: 700,
                  mt: 0.25,
                  color: !online || temperatureStale ? 'text.secondary' : 'text.primary',
                }}
              >
                {value(plant, 'temperature')}
              </Typography>
              {measurementLabel(temperature) && (
                <Typography variant="caption" color="warning.main">
                  {measurementLabel(temperature)}
                </Typography>
              )}
            </Box>
            <Box sx={{ minWidth: 0, borderLeft: 1, borderColor: 'divider', pl: 2 }}>
              <Typography sx={{ fontSize: 15, color: 'text.secondary' }}>Licht</Typography>
              <Typography sx={{ fontSize: 21, fontWeight: 700, mt: 0.5 }}>{light}</Typography>
            </Box>
          </Box>
          <Stack
            direction="row"
            alignItems="center"
            gap={1}
            sx={{ mt: 2.5, color: 'primary.main', minHeight: 24 }}
          >
            <Typography sx={{ fontSize: 17 }}>Details</Typography>
            <ArrowForward className="gb-card-arrow" sx={{ fontSize: 19 }} />
          </Stack>
        </CardContent>
      </CardActionArea>
    </Card>
  );
}

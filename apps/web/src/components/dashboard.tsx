'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  LinearProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { ArrowForward, Circle, LocalFloristOutlined, WbSunnyOutlined } from '@mui/icons-material';
import { api } from '@/lib/api';
import { latest, value } from '@/lib/readings';
import type { Plant, Reading, Settings } from '@/lib/types';
import { QueryState } from './common';

const statusLabels = {
  ONLINE: 'Online',
  OFFLINE: 'Offline',
  DEGRADED: 'Eingeschränkt',
  UNKNOWN: 'Unbekannt',
} as const;

function measurementTime(timestamp: string) {
  const date = new Date(timestamp);
  const today = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat('de-DE', {
    ...(today ? {} : { day: '2-digit', month: '2-digit' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function PlantRow({ plant, freshnessSeconds }: { plant: Plant; freshnessSeconds?: number }) {
  const soil = latest(plant, 'soil_moisture');
  const temperature = latest(plant, 'temperature');
  const shown = [soil, temperature].filter((reading) => reading !== undefined);
  const oldestTimestamp = shown.length
    ? shown.reduce(
        (oldest, reading) => (reading.timestamp < oldest ? reading.timestamp : oldest),
        shown[0].timestamp,
      )
    : null;
  const isStale = (reading?: Reading) =>
    Boolean(
      reading &&
      freshnessSeconds !== undefined &&
      Date.now() - new Date(reading.timestamp).getTime() > freshnessSeconds * 1000,
    );
  const soilStale = isStale(soil);
  const temperatureStale = isStale(temperature);
  const stale = soilStale || temperatureStale;
  const online = plant.node?.status === 'ONLINE';
  const status = plant.node?.status ?? 'UNKNOWN';
  const confirmedLight = Boolean(plant.lightState?.confirmedAt);
  const light = !plant.lightState
    ? '—'
    : !online
      ? 'Unbekannt'
      : !confirmedLight
        ? 'Unbestätigt'
        : plant.lightState.on
          ? `An · ${plant.lightState.brightnessPercent} %`
          : 'Aus';
  const measurementLabel = (reading?: Reading) =>
    reading && (isStale(reading) || !online)
      ? `${isStale(reading) ? 'Veraltet · ' : 'Letzte Messung '}${measurementTime(reading.timestamp)}`
      : null;

  return (
    <TableRow
      sx={{
        display: { xs: 'grid', sm: 'table-row' },
        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
        bgcolor: '#f6f9f5',
        borderTop: { xs: 1, sm: 0 },
        borderColor: 'divider',
        '&:first-of-type': { borderTop: 0 },
        '& > .MuiTableCell-root': {
          borderBottom: { xs: 0, sm: 1 },
          borderColor: 'divider',
          verticalAlign: 'middle',
        },
        '&:last-of-type > .MuiTableCell-root': { borderBottom: 0 },
      }}
    >
      <TableCell
        sx={{
          width: { sm: '29%' },
          gridColumn: { xs: '1 / -1', sm: 'auto' },
          px: { xs: 2, sm: 1, md: 2, lg: 2.5 },
          pt: { xs: 2, sm: 2.5 },
          pb: { xs: 1, sm: 2.5 },
        }}
      >
        <Stack direction="row" spacing={1.5} alignItems="center">
          <Box
            sx={{
              width: 36,
              height: 36,
              borderRadius: '50%',
              bgcolor: '#edf5f0',
              color: '#0c6040',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <LocalFloristOutlined sx={{ fontSize: 24 }} />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography
              sx={{
                fontSize: { xs: 17, sm: 16, md: 18 },
                fontWeight: 600,
                lineHeight: 1.35,
              }}
            >
              {plant.name}
            </Typography>
            <Stack
              direction="row"
              alignItems="center"
              spacing={0.75}
              flexWrap="wrap"
              sx={{ mt: 0.25 }}
            >
              <Typography variant="body2" color="text.secondary" sx={{ fontSize: 13 }}>
                {plant.node?.nodeKey ?? 'Ohne Node'}
              </Typography>
              <Circle
                aria-hidden
                sx={{
                  fontSize: 7,
                  color: online
                    ? 'success.main'
                    : status === 'OFFLINE'
                      ? 'error.main'
                      : 'warning.main',
                }}
              />
              <Typography
                variant="body2"
                color={
                  online ? 'text.secondary' : status === 'OFFLINE' ? 'error.main' : 'warning.main'
                }
                sx={{ fontSize: 13 }}
              >
                {statusLabels[status]}
              </Typography>
            </Stack>
          </Box>
        </Stack>
      </TableCell>
      <TableCell
        sx={{
          width: { sm: '19%' },
          px: { xs: 2, sm: 1, md: 2, lg: 2.5 },
          py: { xs: 1, sm: 2.5 },
          color: !online || soilStale ? 'text.secondary' : 'text.primary',
        }}
      >
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: { xs: 'block', sm: 'none' }, mb: 0.5 }}
        >
          Bodenfeuchte
        </Typography>
        <Typography
          sx={{
            fontSize: { xs: 20, sm: 18, md: 22 },
            fontWeight: 600,
            whiteSpace: 'nowrap',
            lineHeight: 1.3,
          }}
        >
          {value(plant, 'soil_moisture')}
        </Typography>
        {soil && (
          <LinearProgress
            variant="determinate"
            value={Math.max(0, Math.min(100, soil.value))}
            aria-label={`${plant.name}: Bodenfeuchte`}
            sx={{
              height: 4,
              maxWidth: 140,
              mt: 0.75,
              borderRadius: 4,
              bgcolor: 'divider',
              '& .MuiLinearProgress-bar': {
                borderRadius: 4,
                bgcolor: !online || soilStale ? '#9aa79d' : 'primary.main',
              },
            }}
          />
        )}
        {measurementLabel(soil) && (
          <Typography variant="caption" color="warning.main" sx={{ display: 'block', mt: 0.75 }}>
            {measurementLabel(soil)}
          </Typography>
        )}
      </TableCell>
      <TableCell
        sx={{
          width: { sm: '18%' },
          px: { xs: 2, sm: 1, md: 2, lg: 2.5 },
          py: { xs: 1, sm: 2.5 },
          color: !online || temperatureStale ? 'text.secondary' : 'text.primary',
        }}
      >
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: { xs: 'block', sm: 'none' }, mb: 0.5 }}
        >
          Temperatur
        </Typography>
        <Typography
          sx={{
            fontSize: { xs: 20, sm: 18, md: 22 },
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          {value(plant, 'temperature')}
        </Typography>
        {measurementLabel(temperature) && (
          <Typography variant="caption" color="warning.main" sx={{ display: 'block', mt: 0.75 }}>
            {measurementLabel(temperature)}
          </Typography>
        )}
      </TableCell>
      <TableCell
        sx={{
          width: { sm: '18%' },
          px: { xs: 2, sm: 1, md: 2, lg: 2.5 },
          py: { xs: 1.25, sm: 2.5 },
        }}
      >
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: { xs: 'block', sm: 'none' }, mb: 0.5 }}
        >
          Licht
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <WbSunnyOutlined
            aria-hidden
            sx={{
              display: { xs: 'none', lg: 'block' },
              color: confirmedLight && online ? 'secondary.main' : 'text.secondary',
              fontSize: 24,
              flexShrink: 0,
            }}
          />
          <Typography
            sx={{
              fontSize: { xs: 14, md: 16 },
              fontWeight: 500,
              color: confirmedLight && online ? 'text.primary' : 'text.secondary',
            }}
          >
            {light}
          </Typography>
        </Stack>
      </TableCell>
      <TableCell
        align="right"
        sx={{
          width: { sm: '16%' },
          px: { xs: 2, sm: 1, md: 2, lg: 2.5 },
          py: { xs: 1.25, sm: 2.5 },
        }}
      >
        <Button
          component={Link}
          href={`/plants/${plant.id}`}
          aria-label={`${plant.name} öffnen`}
          variant="contained"
          endIcon={<ArrowForward sx={{ fontSize: '18px !important' }} />}
          sx={{
            minHeight: 44,
            px: { xs: 1.5, sm: 0.5, md: 1.25, lg: 1.75 },
            minWidth: 44,
            width: { sm: '100%' },
            maxWidth: { sm: 118 },
            fontSize: 14,
            whiteSpace: 'nowrap',
            '& .MuiButton-endIcon': { ml: { xs: 1, sm: 0, md: 1 }, mr: 0 },
          }}
        >
          <Box component="span" sx={{ display: { xs: 'inline', sm: 'none', md: 'inline' } }}>
            Details
          </Box>
        </Button>
      </TableCell>
      <TableCell
        colSpan={5}
        sx={{
          display: { xs: !online || stale ? 'none' : 'block', sm: 'none' },
          gridColumn: '1 / -1',
          px: 2,
          pt: 0.5,
          pb: 1.5,
          color: stale || !online ? 'warning.main' : 'text.secondary',
        }}
      >
        <Typography variant="caption">
          {oldestTimestamp
            ? `${stale ? 'Messwert veraltet · ' : !online ? 'Letzte Messung ' : 'Messung '}${measurementTime(oldestTimestamp)}`
            : 'Keine Messwerte'}
        </Typography>
      </TableCell>
    </TableRow>
  );
}

export function Dashboard() {
  const plants = useQuery({ queryKey: ['plants'], queryFn: () => api<Plant[]>('/plants') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const threshold = settings.data?.safety.sensorFreshnessSeconds;
  const freshnessSeconds = typeof threshold === 'number' && threshold > 0 ? threshold : undefined;
  const timestamps =
    plants.data?.flatMap((plant) =>
      ['soil_moisture', 'temperature'].flatMap((measurement) => {
        const reading = latest(plant, measurement);
        return reading ? [reading.timestamp] : [];
      }),
    ) ?? [];
  const newestTimestamp = timestamps.length
    ? timestamps.reduce((newest, timestamp) => (timestamp > newest ? timestamp : newest))
    : null;

  return (
    <>
      <Typography
        component="h1"
        variant="h4"
        sx={{
          mb: { xs: 2.5, md: 3 },
          fontSize: { xs: 28, md: 32 },
          fontWeight: 600,
          letterSpacing: '-.04em',
        }}
      >
        Mein Garten
      </Typography>
      <QueryState
        loading={plants.isPending}
        error={plants.error}
        retry={() => {
          void plants.refetch();
        }}
      />
      {plants.data?.length === 0 && (
        <Stack alignItems="flex-start" spacing={2} py={2}>
          <Typography color="text.secondary">Noch keine Pflanzen</Typography>
          <Button component={Link} href="/plants" variant="contained">
            Pflanze anlegen
          </Button>
        </Stack>
      )}
      {plants.data && plants.data.length > 0 && (
        <>
          <TableContainer
            sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}
          >
            <Table
              aria-label="Pflanzen"
              sx={{
                tableLayout: 'fixed',
                display: { xs: 'block', sm: 'table' },
                '& .MuiTableCell-root': { borderColor: 'divider' },
              }}
            >
              <TableHead
                sx={{ display: { xs: 'none', sm: 'table-header-group' }, bgcolor: '#fafcf9' }}
              >
                <TableRow>
                  {['Pflanze', 'Bodenfeuchte', 'Temperatur', 'Licht', ''].map((label, index) => (
                    <TableCell
                      key={index}
                      sx={{
                        width: ['29%', '19%', '18%', '18%', '16%'][index],
                        px: { sm: 1, md: 2, lg: 2.5 },
                        py: 1.5,
                        color: 'text.secondary',
                        fontSize: { sm: 13, md: 14 },
                        lineHeight: 1.4,
                        fontWeight: 400,
                      }}
                    >
                      {label}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody sx={{ display: { xs: 'block', sm: 'table-row-group' } }}>
                {plants.data.map((plant) => (
                  <PlantRow key={plant.id} plant={plant} freshnessSeconds={freshnessSeconds} />
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <Stack
            direction="row"
            justifyContent="flex-end"
            alignItems="center"
            gap={1}
            mt={1.5}
            sx={{ display: { xs: 'none', sm: 'flex' } }}
          >
            <Typography variant="caption" color="text.secondary">
              {newestTimestamp ? `Messung ${measurementTime(newestTimestamp)}` : 'Keine Messwerte'}
            </Typography>
          </Stack>
          {settings.isError && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              Messwertalter nicht geprüft
            </Alert>
          )}
        </>
      )}
    </>
  );
}

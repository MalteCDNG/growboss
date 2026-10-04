'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Box, Card, CardContent, MenuItem, Stack, TextField, Typography } from '@mui/material';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '@/lib/api';
import type { Reading } from '@/lib/types';
import { measurements } from '@/lib/readings';
import { QueryState } from './common';

export function ReadingChart({
  plantId,
  measurement: controlledMeasurement,
  onMeasurementChange,
  targetRange,
}: {
  plantId: string;
  measurement?: string;
  onMeasurementChange?: (measurement: string) => void;
  targetRange?: [number, number];
}) {
  const [localMeasurement, setLocalMeasurement] = useState('soil_moisture');
  const measurement = controlledMeasurement ?? localMeasurement;
  const [hours, setHours] = useState('24');
  const readings = useQuery({
    queryKey: ['readings', plantId, measurement, hours],
    queryFn: () => {
      const from = new Date(Date.now() - Number(hours) * 3600_000).toISOString();
      return api<Reading[]>(
        `/plants/${plantId}/readings?measurement=${measurement}&from=${encodeURIComponent(from)}&limit=1000`,
      );
    },
  });
  const config = measurements[measurement];
  return (
    <Card>
      <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: 2 } }}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          justifyContent="space-between"
          gap={1.5}
          mb={1.5}
          alignItems={{ sm: 'center' }}
        >
          <Box>
            <Typography variant="h6">{config.label}</Typography>
            {measurement === 'soil_moisture' && targetRange && (
              <Typography variant="caption" color="text.secondary">
                Zielbereich {targetRange[0]}–{targetRange[1]} %
              </Typography>
            )}
          </Box>
          <Stack direction="row" spacing={1} sx={{ width: { xs: '100%', sm: 'auto' } }}>
            <TextField
              select
              label="Messgröße"
              value={measurement}
              onChange={(e) => (onMeasurementChange ?? setLocalMeasurement)(e.target.value)}
              sx={{ minWidth: 0, width: { xs: '60%', sm: 175 } }}
            >
              {Object.entries(measurements).map(([key, item]) => (
                <MenuItem key={key} value={key}>
                  {item.label}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              label="Zeitraum"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              sx={{ minWidth: 0, width: { xs: '40%', sm: 130 } }}
            >
              <MenuItem value="24">24 Stunden</MenuItem>
              <MenuItem value="168">7 Tage</MenuItem>
              <MenuItem value="720">30 Tage</MenuItem>
            </TextField>
          </Stack>
        </Stack>
        <QueryState
          loading={readings.isPending}
          error={readings.error}
          retry={() => {
            void readings.refetch();
          }}
        />
        {readings.data &&
          (readings.data.length ? (
            <Box
              key={`${measurement}-${hours}`}
              className="gb-reveal"
              sx={{ height: { xs: 230, sm: 280 }, minWidth: 0 }}
              role="img"
              aria-label={`${config.label}: Verlauf der letzten ${hours} Stunden mit ${readings.data.length} Messpunkten`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={readings.data.map((reading) => ({
                    timestamp: new Date(reading.timestamp).getTime(),
                    value: reading.value,
                  }))}
                  margin={{ top: 10, right: 15, left: 0, bottom: 5 }}
                >
                  <CartesianGrid stroke="#e8ede7" vertical={false} />
                  <XAxis
                    dataKey="timestamp"
                    type="number"
                    domain={['dataMin', 'dataMax']}
                    tickFormatter={(timestamp) =>
                      new Intl.DateTimeFormat('de-DE', {
                        hour: '2-digit',
                        minute: '2-digit',
                        ...(Number(hours) > 24 ? { day: '2-digit', month: '2-digit' } : {}),
                      }).format(timestamp)
                    }
                    tick={{ fontSize: 11 }}
                    minTickGap={45}
                  />
                  <YAxis
                    unit={config.unit}
                    tick={{ fontSize: 11 }}
                    width={48}
                    domain={config.unit === '%' ? [0, 100] : ['auto', 'auto']}
                  />
                  {measurement === 'soil_moisture' && targetRange && (
                    <ReferenceArea
                      y1={targetRange[0]}
                      y2={targetRange[1]}
                      fill="#3b7b5b"
                      fillOpacity={0.08}
                      strokeOpacity={0}
                    />
                  )}
                  <Tooltip
                    labelFormatter={(timestamp) =>
                      new Date(Number(timestamp)).toLocaleString('de-DE')
                    }
                    formatter={(raw) => [
                      `${Number(raw).toLocaleString('de-DE')} ${config.unit}`,
                      config.label,
                    ]}
                  />
                  <Line
                    type="monotone"
                    dataKey="value"
                    stroke={config.color}
                    strokeWidth={2.5}
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </Box>
          ) : (
            <Box
              sx={{
                minHeight: { xs: 230, sm: 280 },
                display: 'grid',
                alignContent: 'center',
                textAlign: 'center',
              }}
            >
              <Typography color="text.secondary">
                Noch keine Messwerte in diesem Zeitraum.
              </Typography>
            </Box>
          ))}
      </CardContent>
    </Card>
  );
}

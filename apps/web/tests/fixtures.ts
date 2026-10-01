import type { IrrigationEvent, Node, Plant, Settings } from '@growboss/contracts';

export const node: Node = {
  id: '00000000-0000-4000-8000-000000000001',
  nodeKey: 'GB-01',
  displayName: 'Tomaten-Node',
  firmwareVersion: '1.0.0',
  lastSeenAt: '2026-10-01T13:21:00.000Z',
  status: 'ONLINE',
  capabilities: ['irrigation.pump', 'irrigation.moisture'],
  devices: [],
};
export const plant: Plant = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Tomate #1',
  species: 'Solanum lycopersicum',
  profileKey: 'tomato',
  nodeId: node.id,
  node,
  latestReadings: [
    {
      id: '00000000-0000-4000-8000-000000000003',
      nodeId: node.id,
      deviceId: '00000000-0000-4000-8000-000000000004',
      measurement: 'soil_moisture',
      value: 47.3,
      unit: 'percent',
      timestamp: '2026-10-01T13:21:00.000Z',
    },
  ],
  lastIrrigation: null,
  lightState: null,
};
export const settings: Settings = {
  system: { mqttHost: 'localhost' },
  safety: {},
  profiles: [
    {
      key: 'tomato',
      name: 'Tomate',
      irrigation: {
        moisture: { targetMin: 40, targetMax: 65 },
        limits: { maxPerCycleMl: 250, minimumIntervalMinutes: 180, maxPerDayMl: 1000 },
      },
      lighting: { photoperiod: { start: '06:00', end: '22:00' }, brightnessPercent: 80 },
      climate: { temperature: { min: 18, max: 28 } },
    },
  ],
};
export const event: IrrigationEvent = {
  id: '00000000-0000-4000-8000-000000000005',
  plantId: plant.id,
  nodeId: node.id,
  commandId: '00000000-0000-4000-8000-000000000006',
  requestedMl: 150,
  actualMl: null,
  source: 'MANUAL',
  status: 'SENT',
  startedAt: '2026-10-01T13:22:00.000Z',
  completedAt: null,
  errorMessage: null,
};

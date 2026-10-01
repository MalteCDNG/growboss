import { PrismaClient } from '@prisma/client';
import { getPlantProfile } from '@growboss/config';

const db = new PrismaClient();
async function main(): Promise<void> {
  const node = await db.node.upsert({
    where: { nodeKey: 'GB-01' },
    create: {
      nodeKey: 'GB-01',
      displayName: 'Grow-Einheit 01',
      status: 'UNKNOWN',
      capabilities: [
        'irrigation.moisture',
        'irrigation.pump',
        'irrigation.water_level',
        'lighting.light',
        'climate.temperature',
        'climate.humidity',
      ],
    },
    update: {},
  });
  // A seeded identity is never resurrected or reassigned after archival.
  if (node.archivedAt) return;
  const devices = [
    {
      deviceKey: 'soil-01',
      type: 'irrigation.moisture',
      category: 'SENSOR' as const,
      name: 'Bodenfeuchte',
    },
    {
      deviceKey: 'temp-01',
      type: 'climate.temperature',
      category: 'SENSOR' as const,
      name: 'Temperatur',
    },
    {
      deviceKey: 'humidity-01',
      type: 'climate.humidity',
      category: 'SENSOR' as const,
      name: 'Luftfeuchtigkeit',
    },
    {
      deviceKey: 'tank-01',
      type: 'irrigation.water_level',
      category: 'SENSOR' as const,
      name: 'Tankfüllstand',
    },
    {
      deviceKey: 'pump-01',
      type: 'irrigation.pump',
      category: 'ACTUATOR' as const,
      name: 'Bewässerungspumpe',
    },
    {
      deviceKey: 'light-01',
      type: 'lighting.light',
      category: 'ACTUATOR' as const,
      name: 'Pflanzenlicht',
    },
  ];
  for (const device of devices)
    await db.device.upsert({
      where: { nodeId_deviceKey: { nodeId: node.id, deviceKey: device.deviceKey } },
      create: {
        ...device,
        nodeId: node.id,
        metadata: device.type === 'irrigation.pump' ? { calibrationMlPerSecond: 10 } : {},
      },
      update: {},
    });
  const existing = await db.plant.findUnique({ where: { nodeId: node.id } });
  const plant =
    existing ??
    (await db.plant.create({
      data: {
        name: 'Tomate #1',
        species: 'Solanum lycopersicum',
        profileKey: 'tomato',
        nodeId: node.id,
      },
    }));
  const profile = getPlantProfile('tomato');
  await db.lightSchedule.upsert({
    where: { plantId: plant.id },
    create: {
      plantId: plant.id,
      enabled: true,
      startTime: profile.lighting.photoperiod.start,
      endTime: profile.lighting.photoperiod.end,
      brightnessPercent: profile.lighting.brightnessPercent,
      timezone: 'Europe/Berlin',
    },
    update: {},
  });
  await db.user.upsert({
    where: { id: '00000000-0000-4000-8000-000000000001' },
    create: { id: '00000000-0000-4000-8000-000000000001', name: 'Local operator' },
    update: {},
  });
  process.stdout.write(
    'Growboss seed created; simulator telemetry is required to mark GB-01 online.\n',
  );
}
void main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Seed failed'}\n`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

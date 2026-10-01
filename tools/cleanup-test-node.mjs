import { createRequire } from 'node:module';

if (process.env.RUN_INTEGRATION !== '1')
  throw new Error('Set RUN_INTEGRATION=1 for fixture cleanup.');
const key = process.env.INTEGRATION_NODE_KEY ?? 'GB-TEST';
if (key === (process.env.SIMULATOR_NODE_KEY ?? 'GB-01'))
  throw new Error('Never clean up the simulator node.');
const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');
const db = new PrismaClient();
try {
  const node = await db.node.findUnique({ where: { nodeKey: key } });
  if (node) {
    if (!/^(integration-|e2e-)/.test(node.firmwareVersion ?? ''))
      throw new Error('Node is not a test fixture.');
    const events = await db.irrigationEvent.findMany({
      where: { nodeId: node.id },
      select: { plantId: true },
    });
    const plants = await db.plant.findMany({
      where: { OR: [{ nodeId: node.id }, { id: { in: events.map((event) => event.plantId) } }] },
    });
    if (
      plants.some(
        (plant) => plant.name !== 'Integration fixture' && !/^E2E Tomate \d+$/.test(plant.name),
      )
    )
      throw new Error('Test node has non-fixture plants; cleanup refused.');
    const plantIds = plants.map((plant) => plant.id);
    await db.$transaction(async (tx) => {
      await tx.auditEvent.deleteMany({
        where: { OR: [{ nodeId: node.id }, { plantId: { in: plantIds } }] },
      });
      await tx.irrigationEvent.deleteMany({ where: { nodeId: node.id } });
      await tx.plant.deleteMany({ where: { id: { in: plantIds } } });
      await tx.node.delete({ where: { id: node.id } });
    });
    console.log(`Removed only disposable integration fixture ${key}.`);
  } else console.log(`No integration fixture ${key} to remove.`);
} finally {
  await db.$disconnect();
}

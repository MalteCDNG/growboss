import type { Prisma } from '@prisma/client';

export async function findNodeForUpdate(tx: Prisma.TransactionClient, id: string) {
  // Node operations share the advisory lock. Hold the row lock as well before reading its state.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))::text`;
  await tx.$queryRaw`SELECT id FROM "Node" WHERE id=${id}::uuid FOR UPDATE`;
  return tx.node.findUnique({ where: { id } });
}

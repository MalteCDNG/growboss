import { profileSchema, type Profile } from '@growboss/contracts';
import { plantProfiles } from '@growboss/config';
import type { Prisma } from '@prisma/client';
import { DomainError } from '../modules/irrigation/domain/safety';

type ProfileStore = Pick<Prisma.TransactionClient, 'plantProfile'>;
export async function resolvePlantProfile(db: ProfileStore, key: string): Promise<Profile> {
  if (Object.hasOwn(plantProfiles, key)) return profileSchema.parse(plantProfiles[key]);
  const stored = await db.plantProfile.findUnique({ where: { key } });
  if (!stored || stored.archivedAt)
    throw new DomainError('PROFILE_NOT_FOUND', 'Das Pflanzenprofil wurde nicht gefunden.', 400);
  return profileSchema.parse(stored.definition);
}
export async function listPlantProfiles(db: ProfileStore): Promise<Profile[]> {
  const stored = await db.plantProfile.findMany({
    where: { archivedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  return [
    ...Object.values(plantProfiles).map((profile) => ({
      ...profileSchema.parse(profile),
      canDelete: false,
    })),
    ...stored
      .filter((item) => !Object.hasOwn(plantProfiles, item.key))
      .map((item) => ({ ...profileSchema.parse(item.definition), canDelete: true })),
  ];
}

export async function lockAssignableProfile(
  db: Prisma.TransactionClient,
  key: string,
): Promise<void> {
  if (!Object.hasOwn(plantProfiles, key)) {
    const lock = `profile:${key}`;
    await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))::text`;
  }
  await resolvePlantProfile(db, key);
}

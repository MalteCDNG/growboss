import { Inject, Injectable } from '@nestjs/common';
import type { OnboardingState } from '@growboss/contracts';
import { PrismaService } from '../../../infrastructure/prisma.service';

const installationId = 'installation';

@Injectable()
export class OnboardingService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async getState(): Promise<OnboardingState> {
    const marker = await this.db.setupState.findUnique({ where: { id: installationId } });
    return { completed: marker !== null, completedAt: marker?.completedAt.toISOString() ?? null };
  }

  async complete(): Promise<OnboardingState> {
    // A native PostgreSQL upsert serializes concurrent completions. Updating only
    // the unchanged singleton ID preserves the first database completion time.
    const marker = await this.db.setupState.upsert({
      where: { id: installationId },
      create: { id: installationId },
      update: { id: installationId },
    });
    return { completed: true, completedAt: marker.completedAt.toISOString() };
  }
}

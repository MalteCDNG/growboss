import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { onboardingStateSchema } from '@growboss/contracts';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnboardingService } from '../src/modules/core/application/onboarding.service';
import { OnboardingController } from '../src/modules/core/api/onboarding.controller';
import { PrismaService } from '../src/infrastructure/prisma.service';

function storage() {
  let marker: { id: string; completedAt: Date; mqttPassword: string } | null = null;
  const state = {
    findUnique: vi.fn(async () => marker),
    upsert: vi.fn(async () => {
      marker ??= {
        id: 'installation',
        completedAt: new Date('2026-10-01T13:21:00.000Z'),
        mqttPassword: 'test-only-secret-not-exposed',
      };
      return marker;
    }),
  };
  return { db: { setupState: state } as unknown as PrismaService, state };
}
describe('Einmaliger Onboarding-Marker', () => {
  it('liest eine neue Installation ohne Schreibzugriff', async () => {
    const fixture = storage();
    const service = new OnboardingService(fixture.db);
    expect(await service.getState()).toEqual({ completed: false, completedAt: null });
    expect(fixture.state.findUnique).toHaveBeenCalledWith({ where: { id: 'installation' } });
    expect(fixture.state.upsert).not.toHaveBeenCalled();
  });
  it('bewahrt den ersten Zeitpunkt und liest ihn nach neu erzeugtem Service aus dem Repository', async () => {
    const fixture = storage();
    const firstService = new OnboardingService(fixture.db);
    const completed = await firstService.complete();
    expect(completed).toEqual({ completed: true, completedAt: '2026-10-01T13:21:00.000Z' });
    const restartedService = new OnboardingService(fixture.db);
    expect(await restartedService.getState()).toEqual(completed);
    expect(await restartedService.complete()).toEqual(completed);
    expect(fixture.state.upsert).toHaveBeenLastCalledWith({
      where: { id: 'installation' },
      create: { id: 'installation' },
      update: { id: 'installation' },
    });
    expect(onboardingStateSchema.parse(completed)).toEqual(completed);
    expect(JSON.stringify(completed)).not.toContain('secret');
    expect(Object.keys(completed).sort()).toEqual(['completed', 'completedAt']);
  });
});
describe('Onboarding-REST ohne Hardware oder Geheimnisse', () => {
  let app: INestApplication;
  let fixture: ReturnType<typeof storage>;
  beforeEach(async () => {
    fixture = storage();
    const module = await Test.createTestingModule({
      controllers: [OnboardingController],
      providers: [OnboardingService, { provide: PrismaService, useValue: fixture.db }],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterEach(async () => app.close());
  it('GET verändert keine Daten und liefert genau den öffentlichen Status', async () => {
    const response = await request(app.getHttpServer()).get('/onboarding');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ completed: false, completedAt: null });
    expect(fixture.state.upsert).not.toHaveBeenCalled();
  });
  it('POST benötigt keinen Body, antwortet 200 und ist bei parallelen Wiederholungen idempotent', async () => {
    const responses = await Promise.all([
      request(app.getHttpServer()).post('/onboarding/complete'),
      request(app.getHttpServer()).post('/onboarding/complete'),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ completed: true, completedAt: '2026-10-01T13:21:00.000Z' });
      expect(onboardingStateSchema.safeParse(response.body).success).toBe(true);
      expect(JSON.stringify(response.body)).not.toContain('test-only-secret');
    }
    const state = await request(app.getHttpServer()).get('/onboarding');
    expect(state.body).toEqual(responses[0]?.body);
  });
});

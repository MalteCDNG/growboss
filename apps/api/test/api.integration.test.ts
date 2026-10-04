import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { json } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreController } from '../src/modules/core/api/core.controller';
import { CoreService } from '../src/modules/core/application/core.service';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { ConfigService } from '../src/infrastructure/config.service';
import { RealtimeService } from '../src/infrastructure/realtime.service';
import { ErrorFilter } from '../src/common/errors';
import { StructuredLogger } from '../src/common/logging';

describe('REST controllers and validation with mocked persistence', () => {
  let app: INestApplication;
  const db = {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    plantProfile: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn() },
    plant: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      delete: vi.fn(),
    },
    node: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn() },
  };
  beforeEach(async () => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => Promise<unknown>) =>
      callback(db),
    );
    db.plant.findMany.mockResolvedValue([]);
    db.plant.findUnique.mockResolvedValue(null);
    const module = await Test.createTestingModule({
      controllers: [CoreController],
      providers: [
        CoreService,
        { provide: PrismaService, useValue: db },
        { provide: ConfigService, useValue: { value: { nodeOfflineSeconds: 45 } } },
        { provide: RealtimeService, useValue: { emit: vi.fn() } },
      ],
    }).compile();
    app = module.createNestApplication({ bodyParser: false });
    app.use(json({ limit: '32kb' }));
    app.useGlobalFilters(new ErrorFilter(new StructuredLogger()));
    await app.init();
  });
  afterEach(async () => {
    await app.close();
    vi.clearAllMocks();
  });
  it('returns plants from the application service', async () => {
    const response = await request(app.getHttpServer()).get('/plants');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });
  it('updates profiles by their stable path key and rejects body keys before writes', async () => {
    const definition = {
      name: 'Tomate angepasst',
      irrigation: {
        moisture: { targetMin: 40, targetMax: 65 },
        limits: { maxPerCycleMl: 250, minimumIntervalMinutes: 180, maxPerDayMl: 1000 },
      },
    };
    const invalid = await request(app.getHttpServer())
      .put('/profiles/tomato')
      .send({ ...definition, key: 'other' });
    expect(invalid.status).toBe(400);
    expect(db.plantProfile.upsert).not.toHaveBeenCalled();
    const updated = await request(app.getHttpServer()).put('/profiles/tomato').send(definition);
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ key: 'tomato', ...definition });
    const missing = await request(app.getHttpServer()).put('/profiles/missing').send(definition);
    expect(missing.status).toBe(404);
    expect(db.plantProfile.upsert).toHaveBeenCalledOnce();
  });
  it('returns 400 for malformed JSON and 413 for an oversized body', async () => {
    const malformed = await request(app.getHttpServer())
      .post('/plants')
      .set('Content-Type', 'application/json')
      .send('{invalid');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
    const oversized = await request(app.getHttpServer())
      .post('/plants')
      .send({ name: 'x'.repeat(40000) });
    expect(oversized.status).toBe(413);
    expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
  it('rejects invalid plant bodies before persistence', async () => {
    const response = await request(app.getHttpServer())
      .post('/plants')
      .send({ name: '', species: 'Tomato', arbitrary: true });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(db.plant.create).not.toHaveBeenCalled();
  });
  it('rejects unknown profiles with a stable error', async () => {
    const response = await request(app.getHttpServer())
      .post('/plants')
      .send({ name: 'Test', species: 'Tomato', profileKey: 'unknown' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('PROFILE_NOT_FOUND');
  });
  it('validates UUID path parameters', async () => {
    const response = await request(app.getHttpServer()).get('/plants/not-a-uuid');
    expect(response.status).toBe(400);
  });
  it('returns consistent domain error responses', async () => {
    const response = await request(app.getHttpServer()).get(
      '/plants/00000000-0000-4000-8000-000000000002',
    );
    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'PLANT_NOT_FOUND', message: 'The plant was not found.' },
    });
  });
});

import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPlantSchema,
  updatePlantSchema,
  irrigationRequestSchema,
  createAutomationRuleSchema,
  updateAutomationRuleSchema,
  lightScheduleSchema,
  nodeProvisionRequestSchema,
  nodeUpdateSchema,
  hotspotConfigurationSchema,
  updateProfileSchema,
} from '@growboss/contracts';
import { z } from 'zod';
import { createOpenApiDocument, apiTags } from '../src/common/openapi';
import { CoreController } from '../src/modules/core/api/core.controller';
import { IrrigationController } from '../src/modules/irrigation/api/irrigation.controller';
import { LightingController } from '../src/modules/lighting/api/lighting.controller';
import { SystemController } from '../src/system.controller';
import { OnboardingController } from '../src/modules/core/api/onboarding.controller';
import { OnboardingService } from '../src/modules/core/application/onboarding.service';
import { ProvisioningController } from '../src/modules/provisioning/provisioning.controller';
import { ProvisioningService } from '../src/modules/provisioning/provisioning.service';
import { ContainerMonitorController } from '../src/modules/monitoring/container-monitor.controller';
import { ContainerMonitorService } from '../src/modules/monitoring/container-monitor.service';
import { CoreService } from '../src/modules/core/application/core.service';
import { IrrigationService } from '../src/modules/irrigation/application/irrigation.service';
import { AutomationService } from '../src/modules/irrigation/application/automation.service';
import { LightingService } from '../src/modules/lighting/application/lighting.service';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { ConfigService } from '../src/infrastructure/config.service';
import { MqttService } from '../src/infrastructure/mqtt.service';
import { MetricsService } from '../src/infrastructure/metrics.service';
import { RealtimeService } from '../src/infrastructure/realtime.service';
import type {
  OpenAPIObject,
  OperationObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from '@nestjs/swagger';

describe('Deutsche OpenAPI-Dokumentation ohne Hardwarezugriff', () => {
  let app: INestApplication;
  let document: OpenAPIObject;
  beforeAll(async () => {
    const providers = [
      CoreService,
      IrrigationService,
      AutomationService,
      LightingService,
      PrismaService,
      ConfigService,
      MqttService,
      MetricsService,
      RealtimeService,
      OnboardingService,
      ProvisioningService,
      ContainerMonitorService,
    ].map((provide) => ({ provide, useValue: {} }));
    const module = await Test.createTestingModule({
      controllers: [
        CoreController,
        IrrigationController,
        LightingController,
        SystemController,
        OnboardingController,
        ProvisioningController,
        ContainerMonitorController,
      ],
      providers,
    }).compile();
    app = module.createNestApplication();
    await app.init();
    document = createOpenApiDocument(app);
  });
  afterAll(async () => app.close());

  it('dokumentiert alle 38 echten Operationen mit deutschen Beschreibungen und Fehlerhülle', () => {
    const operations = Object.values(document.paths).flatMap((path) =>
      Object.entries(path ?? {})
        .filter(([method]) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
        .map(([, operation]) => operation as OperationObject),
    );
    expect(operations).toHaveLength(38);
    expect(document.info.title).toBe('Growboss API · Lokale Pflanzensteuerung');
    for (const operation of operations) {
      expect(operation.summary?.length).toBeGreaterThan(10);
      expect(operation.description?.length).toBeGreaterThan(50);
      expect(
        operation.tags?.every((tag) => Object.values(apiTags).includes(tag)),
        JSON.stringify(operation.tags),
      ).toBe(true);
      expect(operation.responses?.['500']).toBeDefined();
    }
    expect(document.tags?.every((tag) => tag.description && tag.description.length > 20)).toBe(
      true,
    );
  });

  it('enthält keine leeren Bodies oder ungültigen Komponentenreferenzen', () => {
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if ('$ref' in value && typeof value.$ref === 'string') {
        expect(value.$ref.startsWith('#/components/schemas/')).toBe(true);
        expect(document.components?.schemas?.[value.$ref.split('/').at(-1) ?? '']).toBeDefined();
      }
      for (const item of Object.values(value)) visit(item);
    };
    visit(document);
    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of ['post', 'put', 'patch'] as const) {
        const operation = item?.[method];
        if (!operation) continue;
        if (path === '/onboarding/complete') {
          expect(operation.requestBody).toBeUndefined();
          continue;
        }
        const body = operation.requestBody as RequestBodyObject;
        expect(body.required, `${method} ${path}`).toBe(true);
        expect(body.content['application/json']?.schema).toHaveProperty('$ref');
        expect(body.content['application/json']?.examples).toHaveProperty('beispiel');
      }
    }
  });

  it('verwendet Request-Beispiele, die von den unveränderten Runtime-Schemas akzeptiert werden', () => {
    const inputs: [string, 'post' | 'put' | 'patch', z.ZodTypeAny][] = [
      ['/profiles/{key}', 'put', updateProfileSchema],
      ['/plants', 'post', createPlantSchema],
      ['/plants/{id}', 'patch', updatePlantSchema],
      ['/plants/{id}/irrigate', 'post', irrigationRequestSchema],
      ['/plants/{id}/automation-rules', 'post', createAutomationRuleSchema],
      ['/automation-rules/{id}', 'patch', updateAutomationRuleSchema],
      ['/plants/{id}/light-schedule', 'put', lightScheduleSchema],
      ['/nodes/provision', 'post', nodeProvisionRequestSchema],
      ['/nodes/{id}/firmware', 'post', nodeProvisionRequestSchema],
      ['/nodes/{id}', 'patch', nodeUpdateSchema],
      ['/hotspot', 'post', hotspotConfigurationSchema],
      [
        '/plants/{id}/light',
        'put',
        z.object({ on: z.boolean(), brightnessPercent: z.number().int().min(0).max(100) }).strict(),
      ],
      [
        '/devices/{id}',
        'patch',
        z
          .object({
            enabled: z.boolean().optional(),
            name: z.string().trim().min(1).max(120).optional(),
            calibrationMlPerSecond: z.number().positive().max(1000).optional(),
          })
          .strict(),
      ],
    ];
    for (const [path, method, schema] of inputs) {
      const body = document.paths[path]?.[method]?.requestBody as RequestBodyObject;
      const example = body.content['application/json']?.examples?.beispiel;
      expect(
        example && 'value' in example && schema.safeParse(example.value).success,
        `${method} ${path}`,
      ).toBe(true);
    }
  });

  it('beschreibt nullable Lichtpläne, asynchrone Commands und leere 204-Antworten korrekt', () => {
    expect(document.paths['/plants/{id}/light-schedule']?.get?.responses?.['200']).toMatchObject({
      content: {
        'application/json': {
          schema: {
            oneOf: [
              { $ref: '#/components/schemas/LightSchedule' },
              { type: 'object', nullable: true, enum: [null] },
            ],
          },
        },
      },
    });
    expect(document.paths['/plants/{id}/irrigate']?.post?.responses?.['202']).toBeDefined();
    expect(document.paths['/plants/{id}/irrigate']?.post?.responses?.['201']).toBeUndefined();
    expect(document.paths['/plants/{id}']?.delete?.responses?.['204']).not.toHaveProperty(
      'content',
    );
    expect(document.paths['/automation-rules/{id}']?.delete?.responses?.['204']).not.toHaveProperty(
      'content',
    );
    expect(document.paths['/onboarding/complete']?.post?.responses?.['200']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingState' } } },
    });
    expect(document.paths['/onboarding/complete']?.post?.responses?.['201']).toBeUndefined();
  });

  it('beschreibt Parameter, Health-503, Text-Metriken und SSE als tatsächliche Wire-Formate', () => {
    const parameters = document.paths['/plants/{id}/readings']?.get?.parameters ?? [];
    expect(
      parameters
        .filter((parameter) => 'in' in parameter && parameter.in === 'query')
        .map((parameter) => ('name' in parameter ? parameter.name : '')),
    ).toEqual(expect.arrayContaining(['from', 'to', 'measurement', 'limit']));
    expect(document.paths['/health']?.get?.responses?.['503']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Health' } } },
    });
    expect(document.paths['/health']?.get?.responses?.['429']).toBeUndefined();
    expect(document.paths['/metrics']?.get?.responses?.['200']).toMatchObject({
      content: { 'text/plain; version=0.0.4; charset=utf-8': { schema: { type: 'string' } } },
    });
    expect(document.paths['/events']?.get?.responses?.['200']).toMatchObject({
      content: { 'text/event-stream': { schema: { type: 'string' } } },
    });
    expect(document.paths['/events']?.get?.responses?.['429']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
    });
    expect(document.paths['/metrics']?.get?.responses?.['500']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
    });
    expect(document.paths['/plants/{id}/irrigate']?.post?.responses?.['429']).toHaveProperty(
      'headers.Retry-After',
    );
  });
  it('zeigt zustandskonsistente Beispiele für Fehler, Onboarding und bestätigte Bewässerung', () => {
    const codesByStatus: Record<string, string> = {
      '413': 'PAYLOAD_TOO_LARGE',
      '429': 'RATE_LIMIT_EXCEEDED',
      '500': 'INTERNAL_ERROR',
    };
    for (const path of Object.values(document.paths)) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        for (const [status, response] of Object.entries(path?.[method]?.responses ?? {})) {
          const content = (response as ResponseObject).content?.['application/json'];
          if (
            !content?.schema ||
            !('$ref' in content.schema) ||
            content.schema.$ref !== '#/components/schemas/ErrorResponse'
          )
            continue;
          const sample = content.example as {
            error: { code: string; message: string; details?: unknown };
          };
          expect(sample.error.code).toBeTruthy();
          expect((response as ResponseObject).description).toContain(sample.error.code);
          if (codesByStatus[status]) expect(sample.error.code).toBe(codesByStatus[status]);
          if (status !== '400') expect(sample.error).not.toHaveProperty('details');
        }
      }
    }
    expect(document.paths['/plants/{id}/irrigate']?.post?.responses?.['503']).toMatchObject({
      content: { 'application/json': { example: { error: { code: 'MQTT_PUBLISH_FAILED' } } } },
    });
    expect(document.paths['/nodes/provision']?.post?.responses?.['503']).toMatchObject({
      content: {
        'application/json': { example: { error: { code: 'FIRMWARE_BUILDER_UNAVAILABLE' } } },
      },
    });
    expect(document.paths['/onboarding']?.get?.responses?.['200']).toMatchObject({
      content: { 'application/json': { example: { completed: false, completedAt: null } } },
    });
    expect(document.paths['/onboarding/complete']?.post?.responses?.['200']).toMatchObject({
      content: {
        'application/json': {
          example: { completed: true, completedAt: '2026-10-01T13:21:00.000Z' },
        },
      },
    });
    const schemas = document.components?.schemas;
    expect((schemas?.Plant as SchemaObject).properties?.archivedAt).toMatchObject({
      example: null,
    });
    expect((schemas?.Device as SchemaObject).properties?.category).toMatchObject({
      example: 'ACTUATOR',
    });
    expect((schemas?.Device as SchemaObject).properties?.name).toMatchObject({
      example: 'Bewässerungspumpe',
    });
    expect(schemas?.OnboardingState).toMatchObject({
      example: { completed: false, completedAt: null },
    });
    const properties = (schemas?.IrrigationEvent as SchemaObject).properties as Record<
      string,
      SchemaObject
    >;
    expect(properties.status).toMatchObject({ example: 'COMPLETED' });
    expect(properties.errorMessage).toMatchObject({ example: null });
    const started = Date.parse(String(properties.startedAt?.example));
    const sent = Date.parse(String(properties.sentAt?.example));
    const completed = Date.parse(String(properties.completedAt?.example));
    const expires = Date.parse(String(properties.expiresAt?.example));
    expect(started).toBeLessThanOrEqual(sent);
    expect(sent).toBeLessThan(completed);
    expect(completed).toBeLessThan(expires);
  });
  it('dokumentiert private Firmwarearchive und enthält keine Passwörter in Statusschemas', () => {
    expect(document.paths['/nodes/{id}']?.delete?.responses?.['204']).not.toHaveProperty('content');
    expect(document.paths['/nodes/{id}']?.delete?.responses?.['409']).toBeDefined();
    expect(document.paths['/nodes/{id}']?.delete?.responses?.['503']).toBeDefined();
    expect(document.paths['/nodes/provision']?.post?.responses?.['202']).toBeDefined();
    expect(document.paths['/nodes/{id}/firmware']?.post?.responses?.['202']).toBeDefined();
    expect(document.paths['/firmware-builds/{id}/download']?.get?.responses?.['200']).toMatchObject(
      {
        content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
        headers: { 'Cache-Control': { description: 'private, no-store' } },
      },
    );
    const schemas = document.components?.schemas;
    for (const key of ['FirmwareBuild', 'NodeSetup', 'HotspotStatus', 'Node'])
      expect(JSON.stringify(schemas?.[key])).not.toContain('"password"');
    expect(schemas?.HotspotConfiguration).toMatchObject({
      properties: { password: { writeOnly: true } },
    });
    expect(schemas?.FirmwareBuild).toMatchObject({
      properties: {
        finishedAt: { example: null },
        errorMessage: { example: null },
        downloadUrl: { example: null },
      },
    });
  });
});

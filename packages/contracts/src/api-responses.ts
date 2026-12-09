import { z } from 'zod';
import { boardSchema, nodeHardwareSchema } from './hardware';
import { measurementSchema, nodeStatusSchema } from './mqtt';
import {
  automationActionSchema,
  automationConditionSchema,
  profileSchema,
  timezoneSchema,
} from './plants';
import { isoDate, nodeKeySchema, timeSchema } from './shared';

export const deviceSchema = z
  .object({
    id: z.string().uuid(),
    nodeId: z.string().uuid(),
    deviceKey: nodeKeySchema,
    type: z.string(),
    category: z.enum(['SENSOR', 'ACTUATOR']),
    name: z.string(),
    enabled: z.boolean(),
    metadata: z.record(z.unknown()),
  })
  .passthrough();
export const sensorReadingSchema = z
  .object({
    id: z.string().uuid(),
    timestamp: isoDate,
    nodeId: z.string().uuid(),
    deviceId: z.string().uuid(),
    measurement: measurementSchema,
    value: z.number().finite(),
    unit: z.string(),
  })
  .passthrough();
export const irrigationEventSchema = z
  .object({
    id: z.string().uuid(),
    plantId: z.string().uuid(),
    nodeId: z.string().uuid(),
    commandId: z.string().uuid(),
    requestedMl: z.number(),
    actualMl: z.number().nullable(),
    source: z.enum(['MANUAL', 'AUTOMATION', 'SCHEDULE', 'API']),
    status: z.enum(['PENDING', 'SENT', 'COMPLETED', 'FAILED', 'TIMED_OUT']),
    startedAt: isoDate,
    completedAt: isoDate.nullable(),
    errorMessage: z.string().nullable(),
  })
  .passthrough();
export const lightStateSchema = z
  .object({
    on: z.boolean(),
    brightnessPercent: z.number(),
    updatedAt: isoDate,
    confirmedAt: isoDate.nullable().optional(),
  })
  .passthrough();
export const nodeSchema = z
  .object({
    id: z.string().uuid(),
    nodeKey: nodeKeySchema,
    displayName: z.string(),
    firmwareVersion: z.string().nullable(),
    lastSeenAt: isoDate.nullable(),
    status: nodeStatusSchema,
    capabilities: z.array(z.string()),
    board: boardSchema.nullable().optional(),
    hardware: nodeHardwareSchema.nullable().optional(),
    devices: z.array(deviceSchema),
    plant: z
      .object({ id: z.string().uuid(), name: z.string() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();
export const plantSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    species: z.string(),
    profileKey: z.string(),
    nodeId: z.string().uuid().nullable(),
    node: nodeSchema.nullable(),
    latestReadings: z.array(sensorReadingSchema),
    lastIrrigation: irrigationEventSchema.nullable(),
    lightState: lightStateSchema.nullable(),
  })
  .passthrough();
export const lightScheduleResponseSchema = z
  .object({
    id: z.string().uuid(),
    plantId: z.string().uuid(),
    enabled: z.boolean(),
    startTime: timeSchema,
    endTime: timeSchema,
    brightnessPercent: z.number(),
    timezone: timezoneSchema,
  })
  .passthrough();
export const automationRuleSchema = z
  .object({
    id: z.string().uuid(),
    plantId: z.string().uuid(),
    module: z.literal('irrigation'),
    name: z.string(),
    enabled: z.boolean(),
    condition: automationConditionSchema,
    action: automationActionSchema,
    cooldownSeconds: z.number(),
  })
  .passthrough();
export const healthSchema = z
  .object({
    status: z.enum(['ok', 'degraded']),
    database: z.string(),
    mqtt: z.string(),
    timestamp: isoDate,
  })
  .passthrough();

export const settingsSchema = z
  .object({
    system: z.record(z.unknown()),
    safety: z.record(z.unknown()),
    profiles: z.array(profileSchema),
  })
  .passthrough();
export type Device = z.infer<typeof deviceSchema>;
export type Node = z.infer<typeof nodeSchema>;
export type SensorReading = z.infer<typeof sensorReadingSchema>;
export type IrrigationEvent = z.infer<typeof irrigationEventSchema>;
export type Plant = z.infer<typeof plantSchema>;
export type LightSchedule = z.infer<typeof lightScheduleResponseSchema>;
export type AutomationRule = z.infer<typeof automationRuleSchema>;
export type Health = z.infer<typeof healthSchema>;
export type Settings = z.infer<typeof settingsSchema>;

export const containerStatusSchema = z
  .object({
    service: z.enum([
      'growboss-web',
      'growboss-api',
      'growboss-db',
      'growboss-mqtt',
      'growboss-firmware-builder',
      'growboss-prometheus',
      'growboss-grafana',
      'growboss-container-monitor',
      'growboss-simulator',
    ]),
    state: z.enum([
      'created',
      'running',
      'paused',
      'restarting',
      'removing',
      'exited',
      'dead',
      'missing',
      'unknown',
    ]),
    health: z.enum(['starting', 'healthy', 'unhealthy', 'none']),
    startedAt: isoDate.nullable(),
    uptimeSeconds: z.number().int().nonnegative().nullable(),
    restartCount: z.number().int().nonnegative().nullable(),
  })
  .strict();
export const containerMonitorSchema = z
  .object({
    available: z.boolean(),
    reason: z.enum(['not_configured', 'unreachable']).nullable(),
    checkedAt: isoDate,
    containers: z.array(containerStatusSchema).max(32),
  })
  .strict();
export type ContainerStatus = z.infer<typeof containerStatusSchema>;
export type ContainerMonitor = z.infer<typeof containerMonitorSchema>;

export const onboardingStateSchema = z
  .object({
    completed: z.boolean(),
    completedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
export type OnboardingState = z.infer<typeof onboardingStateSchema>;

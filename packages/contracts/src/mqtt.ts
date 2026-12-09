import { z } from 'zod';
import { nodeKeySchema } from './shared';

export const measurementSchema = z.enum([
  'soil_moisture',
  'temperature',
  'humidity',
  'water_level',
  'ec',
  'ph',
]);
export const nodeStatusSchema = z.enum(['ONLINE', 'OFFLINE', 'DEGRADED', 'UNKNOWN']);
const measurementLimits = {
  soil_moisture: { min: 0, max: 100, unit: 'percent' },
  temperature: { min: -80, max: 120, unit: 'celsius' },
  humidity: { min: 0, max: 100, unit: 'percent' },
  water_level: { min: 0, max: 100, unit: 'percent' },
  ec: { min: 0, max: Infinity, unit: 'mS/cm' },
  ph: { min: 0, max: 14, unit: 'pH' },
};

export const readingSchema = z
  .object({
    deviceId: nodeKeySchema,
    measurement: measurementSchema,
    value: z.number().finite(),
    unit: z.string().min(1).max(24),
  })
  .strict()
  .superRefine((reading, ctx) => {
    const { min, max, unit } = measurementLimits[reading.measurement];
    if (reading.value < min || reading.value > max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'Reading outside physical range',
      });
    }
    if (reading.unit !== unit) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['unit'],
        message: `Expected unit ${unit}`,
      });
    }
  });

export const telemetrySchema = z
  .object({
    timestamp: z.string().datetime({ offset: true }),
    nodeId: nodeKeySchema,
    readings: z.array(readingSchema).min(1).max(64),
  })
  .strict()
  .superRefine((value, ctx) => {
    const identities = value.readings.map((r) => `${r.deviceId}:${r.measurement}`);
    if (new Set(identities).size !== identities.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['readings'],
        message: 'Duplicate reading in payload',
      });
  });
export const statusSchema = z
  .object({
    nodeId: nodeKeySchema,
    firmwareVersion: z.string().min(1).max(64),
    uptimeSeconds: z.number().int().nonnegative(),
    capabilities: z.array(z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/)).max(64),
    status: z.enum(['ONLINE', 'OFFLINE', 'DEGRADED']).default('ONLINE'),
  })
  .strict();

const commandBase = { commandId: z.string().uuid() };
export const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...commandBase,
      type: z.literal('irrigation.dispense'),
      payload: z
        .object({
          amountMl: z.number().int().positive().max(1000),
          maxDurationSeconds: z.number().int().positive().max(120),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal('lighting.set'),
      payload: z
        .object({ on: z.boolean(), brightnessPercent: z.number().int().min(0).max(100) })
        .strict(),
    })
    .strict(),
]);
export const commandResultSchema = z
  .object({
    commandId: z.string().uuid(),
    type: z.enum(['irrigation.dispense.completed', 'lighting.set.completed']),
    success: z.boolean(),
    payload: z
      .object({
        requestedMl: z.number().nonnegative().max(1000).optional(),
        actualMl: z.number().nonnegative().max(1000).optional(),
        on: z.boolean().optional(),
        brightnessPercent: z.number().min(0).max(100).optional(),
        errorMessage: z.string().max(500).optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine((result, ctx) => {
    if (
      result.success &&
      result.type === 'irrigation.dispense.completed' &&
      (result.payload.requestedMl === undefined || result.payload.actualMl === undefined)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payload'],
        message: 'Successful dispense requires requestedMl and actualMl',
      });
    if (
      result.success &&
      result.type === 'lighting.set.completed' &&
      (result.payload.on === undefined || result.payload.brightnessPercent === undefined)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payload'],
        message: 'Successful light update requires on and brightnessPercent',
      });
  });

export type Measurement = z.infer<typeof measurementSchema>;
export type Telemetry = z.infer<typeof telemetrySchema>;
export type NodeStatus = z.infer<typeof statusSchema>;
export type Command = z.infer<typeof commandSchema>;
export type CommandResult = z.infer<typeof commandResultSchema>;

export const topicKinds = ['status', 'telemetry', 'commands', 'events', 'config'] as const;
export type TopicKind = (typeof topicKinds)[number];
const topic = (key: string, kind: TopicKind) =>
  `growboss/nodes/${nodeKeySchema.parse(key)}/${kind}`;
export const topics = {
  status: (key: string) => topic(key, 'status'),
  telemetry: (key: string) => topic(key, 'telemetry'),
  commands: (key: string) => topic(key, 'commands'),
  events: (key: string) => topic(key, 'events'),
  config: (key: string) => topic(key, 'config'),
};
export const topicSubscriptions = [
  'growboss/nodes/+/status',
  'growboss/nodes/+/telemetry',
  'growboss/nodes/+/events',
];
export function parseTopic(value: string): { nodeKey: string; kind: TopicKind } | null {
  const match =
    /^growboss\/nodes\/([A-Za-z0-9_-]{1,64})\/(status|telemetry|commands|events|config)$/.exec(
      value,
    );
  return match ? { nodeKey: match[1], kind: match[2] as TopicKind } : null;
}

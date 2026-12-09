import { z } from 'zod';
import { nodeSchema } from './api-responses';
import { boardPinPolicy, boardSchema, defaultNodeHardware, nodeHardwareSchema } from './hardware';
import { isoDate } from './shared';

const ssidSchema = z
  .string()
  .min(1)
  .refine(
    (value) => new TextEncoder().encode(value).length <= 32,
    'SSID must be at most 32 UTF-8 bytes',
  );
const wifiPasswordSchema = z
  .string()
  .refine(
    (value) => value === '' || /^[\x20-\x7e]{8,63}$/.test(value),
    'Wi-Fi password must be empty or 8–63 printable ASCII characters',
  );
export const mqttHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .refine((value) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(value))
      return value.split('.').every((part) => Number(part) <= 255);
    return /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/.test(
      value,
    );
  }, 'Use a DNS hostname or IPv4 address without a URL scheme or port');
export const nodeNetworkSchema = z
  .object({
    mode: z.enum(['wifi', 'hotspot']),
    ssid: ssidSchema.optional(),
    password: wifiPasswordSchema.optional(),
    mqttHost: mqttHostSchema.optional(),
    mqttPort: z.number().int().min(1).max(65535).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === 'wifi' && !value.ssid)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ssid'],
        message: 'Wi-Fi mode requires an SSID',
      });
    if (value.mode === 'hotspot' && (value.ssid !== undefined || value.password !== undefined))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message: 'Hotspot credentials are managed by the host agent',
      });
    if (value.mode === 'hotspot' && (value.mqttHost !== undefined || value.mqttPort !== undefined))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message: 'Hotspot MQTT uses the private host configuration',
      });
  });
export const nodeProvisionRequestSchema = z
  .object({
    requestId: z.string().uuid(),
    displayName: z.string().trim().min(1).max(120),
    board: boardSchema,
    network: nodeNetworkSchema,
    hardware: nodeHardwareSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (!value.hardware) return;
    const policy = boardPinPolicy[value.board];
    const usedPins = new Set<number>();
    for (const key of ['soil', 'tank', 'pump', 'light'] as const) {
      const device = value.hardware[key];
      if (!device.enabled) continue;
      const allowedPins = key === 'soil' || key === 'tank' ? policy.sensors : policy.outputs;
      if (!allowedPins.includes(device.pin))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hardware', key, 'pin'],
          message: 'Pin is not allowed for this board and device',
        });
      if (usedPins.has(device.pin))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hardware', key, 'pin'],
          message: 'Enabled devices must use distinct pins',
        });
      usedPins.add(device.pin);
    }
  })
  .transform((value) => ({
    ...value,
    hardware: value.hardware ?? defaultNodeHardware(value.board),
  }));
export const nodeUpdateSchema = z
  .object({ displayName: z.string().trim().min(1).max(120) })
  .strict();
export const hotspotConfigurationSchema = z
  .object({
    ssid: ssidSchema,
    password: z.string().regex(/^[\x20-\x7e]{8,63}$/),
  })
  .strict();
export const hotspotStatusSchema = z
  .object({
    available: z.boolean(),
    active: z.boolean(),
    ssid: z.string().nullable(),
    address: z.string().nullable(),
    message: z.string().nullable(),
  })
  .strict();
export const nodeSetupSchema = z
  .object({
    boards: z.array(z.object({ id: boardSchema, name: z.string() }).strict()),
    builder: z.object({ available: z.boolean(), message: z.string().nullable() }).strict(),
    hotspot: hotspotStatusSchema,
    mqtt: z
      .object({ hostSuggestion: z.string(), port: z.number().int().min(1).max(65535) })
      .strict(),
  })
  .strict();
export const firmwareBuildSchema = z
  .object({
    id: z.string().uuid(),
    nodeId: z.string().uuid(),
    board: boardSchema,
    status: z.enum(['QUEUED', 'BUILDING', 'READY', 'FAILED']),
    createdAt: isoDate,
    finishedAt: isoDate.nullable(),
    errorMessage: z.string().nullable(),
    downloadUrl: z.string().nullable(),
  })
  .strict();
export const provisionNodeResponseSchema = z
  .object({ node: nodeSchema, build: firmwareBuildSchema })
  .strict();
export type NodeProvisionRequest = z.infer<typeof nodeProvisionRequestSchema>;
export type FirmwareBuild = z.infer<typeof firmwareBuildSchema>;
export type HotspotStatus = z.infer<typeof hotspotStatusSchema>;
export type NodeSetup = z.infer<typeof nodeSetupSchema>;
export type ProvisionNodeResponse = z.infer<typeof provisionNodeResponseSchema>;

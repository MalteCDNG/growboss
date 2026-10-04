import { z } from 'zod';

export const nodeKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const boardSchema = z.enum(['esp32', 'esp32c3', 'esp32s3']);
export type Board = z.infer<typeof boardSchema>;
const gpioSchema = z.number().int().min(0).max(48);
const rawAdcSchema = z.number().int().min(0).max(4095);
export const nodeHardwareSchema = z
  .object({
    soil: z
      .object({ enabled: z.boolean(), pin: gpioSchema, dryRaw: rawAdcSchema, wetRaw: rawAdcSchema })
      .strict(),
    tank: z
      .object({
        enabled: z.boolean(),
        pin: gpioSchema,
        emptyRaw: rawAdcSchema,
        fullRaw: rawAdcSchema,
      })
      .strict(),
    pump: z
      .object({
        enabled: z.boolean(),
        pin: gpioSchema,
        activeHigh: z.boolean(),
        flowMlPerSecond: z.number().finite().positive().max(100),
      })
      .strict(),
    light: z.object({ enabled: z.boolean(), pin: gpioSchema, activeHigh: z.boolean() }).strict(),
  })
  .strict()
  .superRefine((hardware, context) => {
    if (hardware.soil.dryRaw === hardware.soil.wetRaw)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['soil', 'wetRaw'],
        message: 'Dry and wet calibration must differ',
      });
    if (hardware.tank.emptyRaw === hardware.tank.fullRaw)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tank', 'fullRaw'],
        message: 'Empty and full calibration must differ',
      });
    if (hardware.pump.enabled && !hardware.tank.enabled)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tank', 'enabled'],
        message: 'An enabled pump requires an enabled tank sensor',
      });
  });
export type NodeHardware = z.infer<typeof nodeHardwareSchema>;
export const boardPinPolicy: Record<
  Board,
  { sensors: readonly number[]; outputs: readonly number[] }
> = {
  esp32: {
    sensors: [32, 33, 34, 35, 36, 39],
    outputs: [4, 13, 14, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33],
  },
  esp32c3: { sensors: [0, 1, 3, 4], outputs: [4, 5, 6, 7, 10] },
  esp32s3: {
    sensors: [1, 2, 4, 5, 6, 7, 8, 9, 10],
    outputs: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42],
  },
};
export function defaultNodeHardware(board: Board, enabled = false): NodeHardware {
  const pins = { esp32: [34, 35, 26, 27], esp32c3: [0, 1, 6, 7], esp32s3: [1, 2, 16, 17] }[board];
  return {
    soil: { enabled, pin: pins[0]!, dryRaw: 3000, wetRaw: 1000 },
    tank: { enabled, pin: pins[1]!, emptyRaw: 1000, fullRaw: 3000 },
    pump: { enabled, pin: pins[2]!, activeHigh: true, flowMlPerSecond: 10 },
    light: { enabled, pin: pins[3]!, activeHigh: true },
  };
}
export const measurementSchema = z.enum([
  'soil_moisture',
  'temperature',
  'humidity',
  'water_level',
  'ec',
  'ph',
]);
export const nodeStatusSchema = z.enum(['ONLINE', 'OFFLINE', 'DEGRADED', 'UNKNOWN']);
export const readingSchema = z
  .object({
    deviceId: nodeKeySchema,
    measurement: measurementSchema,
    value: z.number().finite(),
    unit: z.string().min(1).max(24),
  })
  .strict()
  .superRefine((reading, ctx) => {
    const percent = ['soil_moisture', 'humidity', 'water_level'].includes(reading.measurement);
    if (
      (percent && (reading.value < 0 || reading.value > 100)) ||
      (reading.measurement === 'ph' && (reading.value < 0 || reading.value > 14)) ||
      (reading.measurement === 'ec' && reading.value < 0) ||
      (reading.measurement === 'temperature' && (reading.value < -80 || reading.value > 120))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'Reading outside physical range',
      });
    }
    const expected = {
      soil_moisture: 'percent',
      humidity: 'percent',
      water_level: 'percent',
      temperature: 'celsius',
      ec: 'mS/cm',
      ph: 'pH',
    }[reading.measurement];
    if (reading.unit !== expected)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['unit'],
        message: `Expected unit ${expected}`,
      });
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
export const irrigationRequestSchema = z
  .object({ amountMl: z.number().int().positive().max(1000) })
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

export const createPlantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    species: z.string().trim().min(1).max(120),
    profileKey: nodeKeySchema.default('tomato'),
    nodeId: z.string().uuid().nullable().optional(),
  })
  .strict();
export const updatePlantSchema = createPlantSchema.partial();
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const timezoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Invalid IANA timezone');
export const lightScheduleSchema = z
  .object({
    enabled: z.boolean(),
    startTime: timeSchema,
    endTime: timeSchema,
    brightnessPercent: z.number().int().min(0).max(100),
    timezone: timezoneSchema,
  })
  .strict()
  .refine((value) => value.startTime !== value.endTime, {
    path: ['endTime'],
    message: 'Start and end must differ',
  });
export const automationConditionSchema = z
  .object({
    measurement: z.literal('soil_moisture'),
    operator: z.literal('lt'),
    threshold: z.number().min(0).max(100),
  })
  .strict();
export const automationActionSchema = z
  .object({
    type: z.literal('irrigation.dispense'),
    amountMl: z.number().int().positive().max(1000),
  })
  .strict();
export const createAutomationRuleSchema = z
  .object({
    module: z.literal('irrigation'),
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    condition: automationConditionSchema,
    action: automationActionSchema,
    cooldownSeconds: z.number().int().min(1).max(604800),
  })
  .strict();
export const updateAutomationRuleSchema = createAutomationRuleSchema.partial();

export type Measurement = z.infer<typeof measurementSchema>;
export type Telemetry = z.infer<typeof telemetrySchema>;
export type NodeStatus = z.infer<typeof statusSchema>;
export type Command = z.infer<typeof commandSchema>;
export type CommandResult = z.infer<typeof commandResultSchema>;
export type CreatePlant = z.infer<typeof createPlantSchema>;
export type IrrigationRequest = z.infer<typeof irrigationRequestSchema>;
export type LightScheduleInput = z.infer<typeof lightScheduleSchema>;
export type AutomationCondition = z.infer<typeof automationConditionSchema>;
export type AutomationAction = z.infer<typeof automationActionSchema>;
export type CreateAutomationRule = z.infer<typeof createAutomationRuleSchema>;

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

// API read projections live beside command contracts so both clients agree on the wire format.
const isoDate = z.string().datetime({ offset: true });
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
export const profileSchema = z
  .object({
    canDelete: z.boolean().optional(),
    key: nodeKeySchema,
    name: z.string().trim().min(1).max(120),
    irrigation: z
      .object({
        moisture: z
          .object({
            targetMin: z.number().min(0).max(100),
            targetMax: z.number().min(0).max(100),
          })
          .strict()
          .refine((value) => value.targetMin <= value.targetMax, {
            path: ['targetMax'],
            message: 'Target maximum must be at least the minimum',
          }),
        limits: z
          .object({
            maxPerCycleMl: z.number().int().positive().max(1000),
            minimumIntervalMinutes: z.number().int().positive(),
            maxPerDayMl: z.number().int().positive(),
          })
          .strict()
          .refine((value) => value.maxPerDayMl >= value.maxPerCycleMl, {
            path: ['maxPerDayMl'],
            message: 'Daily limit must be at least the per-cycle limit',
          }),
      })
      .strict(),
    lighting: z
      .object({
        photoperiod: z
          .object({ start: timeSchema, end: timeSchema })
          .strict()
          .refine((value) => value.start !== value.end, {
            path: ['end'],
            message: 'Start and end must differ',
          }),
        brightnessPercent: z.number().int().min(0).max(100),
      })
      .strict()
      .optional(),
    climate: z
      .object({
        temperature: z
          .object({ min: z.number().min(-80).max(120), max: z.number().min(-80).max(120) })
          .strict()
          .refine((value) => value.min <= value.max, {
            path: ['max'],
            message: 'Temperature maximum must be at least the minimum',
          }),
      })
      .strict()
      .optional(),
  })
  .passthrough();
export const createProfileSchema = profileSchema.omit({ canDelete: true }).strict();
export const updateProfileSchema = createProfileSchema.omit({ key: true });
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
export type Profile = z.infer<typeof profileSchema>;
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
    const used = new Set<number>();
    for (const key of ['soil', 'tank', 'pump', 'light'] as const) {
      const device = value.hardware[key];
      if (!device.enabled) continue;
      if (
        !(key === 'soil' || key === 'tank' ? policy.sensors : policy.outputs).includes(device.pin)
      )
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hardware', key, 'pin'],
          message: 'Pin is not allowed for this board and device',
        });
      if (used.has(device.pin))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hardware', key, 'pin'],
          message: 'Enabled devices must use distinct pins',
        });
      used.add(device.pin);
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

import { z } from 'zod';
import { nodeKeySchema, timeSchema } from './shared';

export const irrigationRequestSchema = z
  .object({ amountMl: z.number().int().positive().max(1000) })
  .strict();

export const createPlantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    species: z.string().trim().min(1).max(120),
    profileKey: nodeKeySchema.default('tomato'),
    nodeId: z.string().uuid().nullable().optional(),
  })
  .strict();
export const updatePlantSchema = createPlantSchema.partial();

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

export type CreatePlant = z.infer<typeof createPlantSchema>;
export type IrrigationRequest = z.infer<typeof irrigationRequestSchema>;
export type LightScheduleInput = z.infer<typeof lightScheduleSchema>;
export type AutomationCondition = z.infer<typeof automationConditionSchema>;
export type AutomationAction = z.infer<typeof automationActionSchema>;
export type CreateAutomationRule = z.infer<typeof createAutomationRuleSchema>;

const moistureTargetSchema = z
  .object({
    targetMin: z.number().min(0).max(100),
    targetMax: z.number().min(0).max(100),
  })
  .strict()
  .refine((value) => value.targetMin <= value.targetMax, {
    path: ['targetMax'],
    message: 'Target maximum must be at least the minimum',
  });

const wateringLimitsSchema = z
  .object({
    maxPerCycleMl: z.number().int().positive().max(1000),
    minimumIntervalMinutes: z.number().int().positive(),
    maxPerDayMl: z.number().int().positive(),
  })
  .strict()
  .refine((value) => value.maxPerDayMl >= value.maxPerCycleMl, {
    path: ['maxPerDayMl'],
    message: 'Daily limit must be at least the per-cycle limit',
  });

const photoperiodSchema = z
  .object({ start: timeSchema, end: timeSchema })
  .strict()
  .refine((value) => value.start !== value.end, {
    path: ['end'],
    message: 'Start and end must differ',
  });

const temperatureRangeSchema = z
  .object({ min: z.number().min(-80).max(120), max: z.number().min(-80).max(120) })
  .strict()
  .refine((value) => value.min <= value.max, {
    path: ['max'],
    message: 'Temperature maximum must be at least the minimum',
  });

export const profileSchema = z
  .object({
    canDelete: z.boolean().optional(),
    key: nodeKeySchema,
    name: z.string().trim().min(1).max(120),
    irrigation: z
      .object({
        moisture: moistureTargetSchema,
        limits: wateringLimitsSchema,
      })
      .strict(),
    lighting: z
      .object({
        photoperiod: photoperiodSchema,
        brightnessPercent: z.number().int().min(0).max(100),
      })
      .strict()
      .optional(),
    climate: z
      .object({
        temperature: temperatureRangeSchema,
      })
      .strict()
      .optional(),
  })
  .passthrough();
export const createProfileSchema = profileSchema.omit({ canDelete: true }).strict();
export const updateProfileSchema = createProfileSchema.omit({ key: true });

export type Profile = z.infer<typeof profileSchema>;

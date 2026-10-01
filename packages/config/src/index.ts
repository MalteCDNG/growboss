import { z } from 'zod';

export interface PlantProfile {
  key: string;
  name: string;
  irrigation: {
    moisture: { targetMin: number; targetMax: number };
    limits: { maxPerCycleMl: number; minimumIntervalMinutes: number; maxPerDayMl: number };
  };
  lighting: { photoperiod: { start: string; end: string }; brightnessPercent: number };
  climate: { temperature: { min: number; max: number } };
}
export const plantProfiles: Record<string, PlantProfile> = {
  tomato: {
    key: 'tomato',
    name: 'Tomato',
    irrigation: {
      moisture: { targetMin: 40, targetMax: 65 },
      limits: { maxPerCycleMl: 250, minimumIntervalMinutes: 180, maxPerDayMl: 1000 },
    },
    lighting: { photoperiod: { start: '06:00', end: '22:00' }, brightnessPercent: 80 },
    climate: { temperature: { min: 18, max: 28 } },
  },
};
export function getPlantProfile(key: string): PlantProfile {
  const profile = Object.hasOwn(plantProfiles, key) ? plantProfiles[key] : undefined;
  if (!profile) throw new Error(`Unknown plant profile: ${key}`);
  return profile;
}
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z
    .string()
    .url()
    .refine((v) => /^postgres(ql)?:\/\//.test(v))
    .default('postgresql://growboss:growboss@localhost:5432/growboss'),
  MQTT_URL: z
    .string()
    .url()
    .refine((v) => /^mqtts?:\/\//.test(v))
    .default('mqtt://localhost:1883'),
  MQTT_USERNAME: z.string().min(1).default('growboss'),
  MQTT_PASSWORD: z.string().min(1),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  NODE_OFFLINE_SECONDS: z.coerce.number().int().min(10).max(3600).default(45),
  SENSOR_FRESHNESS_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  MAX_PUMP_DURATION_SECONDS: z.coerce.number().int().min(1).max(120).default(45),
  COMMAND_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(300).default(60),
  TANK_EMPTY_THRESHOLD_PERCENT: z.coerce.number().min(0).max(100).default(5),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  CONTAINER_MONITOR_URL: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    })
    .optional(),
});
export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  apiPort: number;
  databaseUrl: string;
  mqttUrl: string;
  mqttUsername: string;
  mqttPassword: string;
  corsOrigins: string[];
  nodeOfflineSeconds: number;
  sensorFreshnessSeconds: number;
  maxPumpDurationSeconds: number;
  commandTimeoutSeconds: number;
  tankEmptyThresholdPercent: number;
  logLevel: string;
  containerMonitorUrl?: string;
}
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const value = envSchema.parse(env);
  const corsOrigins = value.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (corsOrigins.length === 0 || corsOrigins.some((s) => s === '*' || !/^https?:\/\//.test(s)))
    throw new Error('CORS_ORIGINS must contain explicit HTTP origins');
  if (value.COMMAND_TIMEOUT_SECONDS <= value.MAX_PUMP_DURATION_SECONDS)
    throw new Error('COMMAND_TIMEOUT_SECONDS must exceed MAX_PUMP_DURATION_SECONDS');
  return {
    nodeEnv: value.NODE_ENV,
    apiPort: value.API_PORT,
    databaseUrl: value.DATABASE_URL,
    mqttUrl: value.MQTT_URL,
    mqttUsername: value.MQTT_USERNAME,
    mqttPassword: value.MQTT_PASSWORD,
    corsOrigins,
    nodeOfflineSeconds: value.NODE_OFFLINE_SECONDS,
    sensorFreshnessSeconds: value.SENSOR_FRESHNESS_SECONDS,
    maxPumpDurationSeconds: value.MAX_PUMP_DURATION_SECONDS,
    commandTimeoutSeconds: value.COMMAND_TIMEOUT_SECONDS,
    tankEmptyThresholdPercent: value.TANK_EMPTY_THRESHOLD_PERCENT,
    logLevel: value.LOG_LEVEL,
    containerMonitorUrl: value.CONTAINER_MONITOR_URL,
  };
}

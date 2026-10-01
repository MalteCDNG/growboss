import { nodeKeySchema } from '@growboss/contracts';

export interface SimulatorOptions {
  nodeKey: string;
  mqttUrl: string;
  username: string;
  password: string;
  intervalMs: number;
  offline: boolean;
  offlineAfterSeconds: number | null;
  tankEmpty: boolean;
  moisturePercent: number;
  flowMlPerSecond: number;
  maxCycleMl: number;
  maxPumpSeconds: number;
  maxDayMl: number;
  cooldownSeconds: number;
}

function numeric(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Expected a number between ${min} and ${max}.`);
  }
  return parsed;
}

export function parseOptions(args: string[], env: NodeJS.ProcessEnv): SimulatorOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') continue;
    if (arg === '--offline' || arg === '--tank-empty') {
      flags.add(arg);
      continue;
    }
    if (
      ![
        '--node',
        '--interval-ms',
        '--offline-after',
        '--moisture',
        '--flow-ml-per-second',
        '--cooldown-seconds',
      ].includes(arg)
    ) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    const value = args[++index];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
    values.set(arg, value);
  }
  const nodeKey = nodeKeySchema.parse(values.get('--node') ?? env.SIMULATOR_NODE_KEY ?? 'GB-01');
  const mqttUrl = env.MQTT_URL ?? 'mqtt://localhost:1883';
  if (!/^mqtts?:\/\//.test(mqttUrl)) throw new Error('MQTT_URL must use mqtt:// or mqtts://.');
  const password = env.MQTT_NODE_PASSWORD;
  if (!password || password.startsWith('CHANGE_ME'))
    throw new Error('Set MQTT_NODE_PASSWORD to the node credential in .env.');
  return {
    nodeKey,
    mqttUrl,
    username: nodeKey,
    password,
    intervalMs: numeric(values.get('--interval-ms') ?? env.SIMULATOR_INTERVAL_MS, 5000, 250, 60000),
    offline: flags.has('--offline'),
    offlineAfterSeconds: values.has('--offline-after')
      ? numeric(values.get('--offline-after'), 0, 1, 86400)
      : null,
    tankEmpty: flags.has('--tank-empty') || env.SIMULATOR_TANK_EMPTY === 'true',
    moisturePercent: numeric(values.get('--moisture'), 48, 0, 100),
    flowMlPerSecond: numeric(values.get('--flow-ml-per-second'), 20, 1, 100),
    maxCycleMl: 250,
    maxPumpSeconds: 45,
    maxDayMl: 1000,
    cooldownSeconds: numeric(values.get('--cooldown-seconds'), 30, 0, 10800),
  };
}

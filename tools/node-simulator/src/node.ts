import {
  commandResultSchema,
  commandSchema,
  statusSchema,
  telemetrySchema,
  topics,
  type Command,
  type CommandResult,
  type NodeStatus,
  type Telemetry,
} from '@growboss/contracts';
import type { SimulatorOptions } from './options';

export type Publisher = (topic: string, payload: string, retain?: boolean) => Promise<void>;
const RESULT_CACHE_LIMIT = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export class SimulatedNode {
  private readonly startedAt = Date.now();
  private readonly handled = new Map<string, Promise<CommandResult>>();
  private readonly completedCommands: string[] = [];
  private commandQueue: Promise<void> = Promise.resolve();
  private pendingCommands = 0;
  private lastIrrigationAt = 0;
  private readonly dispensed: { timestamp: number; amountMl: number }[] = [];
  private stopped = false;
  private connectionGeneration = 0;
  private moisture: number;
  private tank: number;
  private light = { on: false, brightnessPercent: 0 };

  constructor(
    readonly options: SimulatorOptions,
    private readonly publish: Publisher,
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.moisture = options.moisturePercent;
    this.tank = options.tankEmpty ? 0 : 80;
  }

  status(status: NodeStatus['status'] = 'ONLINE'): NodeStatus {
    return statusSchema.parse({
      nodeId: this.options.nodeKey,
      firmwareVersion: 'simulator-1.0.0',
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      capabilities: [
        'irrigation.moisture',
        'irrigation.pump',
        'irrigation.water_level',
        'lighting.light',
        'climate.temperature',
        'climate.humidity',
      ],
      status,
    });
  }

  telemetry(): Telemetry {
    if (!this.stopped) this.moisture = Math.max(0, this.moisture - 0.05);
    const round = (value: number) => Math.round(value * 100) / 100;
    return telemetrySchema.parse({
      nodeId: this.options.nodeKey,
      timestamp: new Date().toISOString(),
      readings: [
        {
          deviceId: 'soil-01',
          measurement: 'soil_moisture',
          value: round(this.moisture),
          unit: 'percent',
        },
        {
          deviceId: 'temp-01',
          measurement: 'temperature',
          value: round(23.4 + Math.sin(Date.now() / 60000) * 0.8),
          unit: 'celsius',
        },
        {
          deviceId: 'humidity-01',
          measurement: 'humidity',
          value: round(58 + Math.sin(Date.now() / 120000) * 3),
          unit: 'percent',
        },
        {
          deviceId: 'tank-01',
          measurement: 'water_level',
          value: round(this.tank),
          unit: 'percent',
        },
      ],
    });
  }

  async sendTelemetry(): Promise<void> {
    if (this.stopped) return;
    // Live heartbeats allow the backend to distinguish a new session from a stale retained status.
    await this.publish(topics.status(this.options.nodeKey), JSON.stringify(this.status()), false);
    await this.publish(
      topics.telemetry(this.options.nodeKey),
      JSON.stringify(this.telemetry()),
      false,
    );
  }

  stop(): void {
    this.stopped = true;
    this.connectionGeneration += 1;
  }

  resume(): void {
    this.stopped = false;
  }

  async receive(raw: Buffer | string, retained = false, expirySeconds = 5): Promise<boolean> {
    if (retained || this.stopped || Buffer.byteLength(raw) > 32768) return false;
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString());
    } catch {
      return false;
    }
    const parsed = commandSchema.safeParse(payload);
    if (!parsed.success) return false;
    const command = parsed.data;
    let result = this.handled.get(command.commandId);
    if (!result) {
      if (this.pendingCommands >= 32) return false;
      this.pendingCommands += 1;
      // Remember pending commands as well as completed ones, so QoS 1 duplicates
      // cannot run the pump twice while the original command is in progress.
      const acceptedGeneration = this.connectionGeneration;
      const expiresAt = Date.now() + Math.max(0, Math.min(expirySeconds, 120)) * 1000;
      result = this.commandQueue.then(() =>
        acceptedGeneration === this.connectionGeneration
          ? Date.now() < expiresAt
            ? this.execute(command)
            : this.failed(command, 'COMMAND_EXPIRED')
          : this.failed(command, 'NODE_OFFLINE'),
      );
      this.handled.set(command.commandId, result);
      this.commandQueue = result.then(
        () => undefined,
        () => undefined,
      );
      void result
        .finally(() => {
          this.pendingCommands -= 1;
          this.completedCommands.push(command.commandId);
          while (this.completedCommands.length > RESULT_CACHE_LIMIT) {
            const oldest = this.completedCommands.shift();
            if (oldest) this.handled.delete(oldest);
          }
        })
        .catch(() => undefined);
    }
    const completed = await result;
    await this.publish(
      topics.events(this.options.nodeKey),
      JSON.stringify(commandResultSchema.parse(completed)),
      false,
    );
    return true;
  }

  private async execute(command: Command): Promise<CommandResult> {
    if (command.type === 'lighting.set') {
      if (this.stopped) return this.failed(command, 'NODE_OFFLINE');
      this.light = {
        on: command.payload.on,
        brightnessPercent: command.payload.on ? command.payload.brightnessPercent : 0,
      };
      return {
        commandId: command.commandId,
        type: 'lighting.set.completed',
        success: true,
        payload: this.light,
      };
    }
    const { amountMl, maxDurationSeconds } = command.payload;
    if (this.stopped) return this.failed(command, 'NODE_OFFLINE');
    if (this.tank <= 5) return this.failed(command, 'TANK_EMPTY');
    if (amountMl > this.options.maxCycleMl || maxDurationSeconds > this.options.maxPumpSeconds) {
      return this.failed(command, 'IRRIGATION_LIMIT_EXCEEDED');
    }
    if (Date.now() - this.lastIrrigationAt < this.options.cooldownSeconds * 1000) {
      return this.failed(command, 'COOLDOWN_ACTIVE');
    }
    while (this.dispensed[0] && this.dispensed[0].timestamp < Date.now() - DAY_MS)
      this.dispensed.shift();
    const dayMl = this.dispensed.reduce((sum, event) => sum + event.amountMl, 0);
    if (dayMl + amountMl > this.options.maxDayMl)
      return this.failed(command, 'IRRIGATION_LIMIT_EXCEEDED');
    const durationMs = Math.min(amountMl / this.options.flowMlPerSecond, maxDurationSeconds) * 1000;
    const pumpStartedAt = Date.now();
    const generation = this.connectionGeneration;
    let elapsedMs = 0;
    while (
      elapsedMs < durationMs &&
      !this.stopped &&
      generation === this.connectionGeneration &&
      this.tank > 5
    ) {
      const stepMs = Math.min(250, durationMs - elapsedMs);
      await this.wait(stepMs);
      elapsedMs += stepMs;
    }
    const actualMl = Math.min(
      amountMl,
      Math.round((this.options.flowMlPerSecond * elapsedMs) / 1000),
    );
    this.tank = Math.max(0, this.tank - actualMl / 100);
    this.moisture = Math.min(100, this.moisture + actualMl / 20);
    this.lastIrrigationAt = Math.max(pumpStartedAt, Date.now());
    if (actualMl > 0) this.dispensed.push({ timestamp: this.lastIrrigationAt, amountMl: actualMl });
    const interrupted = this.stopped || generation !== this.connectionGeneration;
    const success = !interrupted && actualMl >= amountMl;
    return {
      commandId: command.commandId,
      type: 'irrigation.dispense.completed',
      success,
      payload: {
        requestedMl: amountMl,
        actualMl,
        ...(success ? {} : { errorMessage: interrupted ? 'NODE_OFFLINE' : 'PUMP_TIMEOUT' }),
      },
    };
  }

  private failed(command: Command, errorMessage: string): CommandResult {
    return {
      commandId: command.commandId,
      type:
        command.type === 'irrigation.dispense'
          ? 'irrigation.dispense.completed'
          : 'lighting.set.completed',
      success: false,
      payload:
        command.type === 'irrigation.dispense'
          ? { requestedMl: command.payload.amountMl, actualMl: 0, errorMessage }
          : { errorMessage },
    };
  }
}

export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 409,
  ) {
    super(message);
  }
}

export interface IrrigationSafety {
  now: Date;
  amountMl: number;
  nodeStatus: string;
  lastSeenAt: Date | null;
  onlineTtlSeconds: number;
  capabilities: string[];
  pump: { enabled: boolean } | null;
  tank: { value: number; timestamp: Date } | null;
  tankFreshnessSeconds: number;
  tankMinimumPercent: number;
  maxPerCycleMl: number;
  maxPerDayMl: number;
  minimumIntervalSeconds: number;
  usedTodayMl: number;
  lastIrrigationAt: Date | null;
  pending: boolean;
}

export function isNodeOnline(
  status: string,
  lastSeenAt: Date | null,
  now: Date,
  ttlSeconds: number,
): boolean {
  return (
    status === 'ONLINE' &&
    lastSeenAt !== null &&
    now.getTime() - lastSeenAt.getTime() >= 0 &&
    now.getTime() - lastSeenAt.getTime() <= ttlSeconds * 1000
  );
}

export function assertIrrigationSafe(input: IrrigationSafety): void {
  if (!isNodeOnline(input.nodeStatus, input.lastSeenAt, input.now, input.onlineTtlSeconds)) {
    throw new DomainError('NODE_OFFLINE', 'The assigned node is currently offline.');
  }
  if (!input.capabilities.includes('irrigation.pump') || !input.pump) {
    throw new DomainError('DEVICE_NOT_FOUND', 'An irrigation pump is required.');
  }
  if (!input.pump.enabled)
    throw new DomainError('DEVICE_DISABLED', 'The irrigation pump is disabled.');
  if (
    !input.tank ||
    input.now.getTime() - input.tank.timestamp.getTime() > input.tankFreshnessSeconds * 1000 ||
    input.tank.timestamp.getTime() > input.now.getTime()
  ) {
    throw new DomainError(
      'TANK_STATUS_UNKNOWN',
      'A fresh tank reading is required before irrigation.',
    );
  }
  if (input.tank.value <= input.tankMinimumPercent)
    throw new DomainError('TANK_EMPTY', 'The water tank is empty or below its safe minimum.');
  if (
    !Number.isFinite(input.amountMl) ||
    input.amountMl <= 0 ||
    input.amountMl > input.maxPerCycleMl ||
    input.usedTodayMl + input.amountMl > input.maxPerDayMl
  ) {
    throw new DomainError(
      'IRRIGATION_LIMIT_EXCEEDED',
      'The requested water amount exceeds the configured safety limit.',
    );
  }
  if (input.pending)
    throw new DomainError(
      'COMMAND_PENDING',
      'An irrigation command is already awaiting confirmation.',
    );
  if (
    input.lastIrrigationAt &&
    input.now.getTime() - input.lastIrrigationAt.getTime() < input.minimumIntervalSeconds * 1000
  ) {
    throw new DomainError('COOLDOWN_ACTIVE', 'The irrigation cooldown is still active.');
  }
}

export function automationMatches(
  value: number,
  threshold: number,
  now: Date,
  lastTriggeredAt: Date | null,
  cooldownSeconds: number,
): boolean {
  return (
    Number.isFinite(value) &&
    value < threshold &&
    (!lastTriggeredAt || now.getTime() - lastTriggeredAt.getTime() >= cooldownSeconds * 1000)
  );
}

/** A rolling 24-hour window prevents midnight boundary bursts and DST surprises. */
export function irrigationWindowStart(now: Date): Date {
  return new Date(now.getTime() - 24 * 60 * 60 * 1000);
}

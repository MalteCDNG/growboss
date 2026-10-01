import { describe, expect, it } from 'vitest';
import {
  assertIrrigationSafe,
  automationMatches,
  DomainError,
  IrrigationSafety,
  irrigationWindowStart,
  isNodeOnline,
} from '../src/modules/irrigation/domain/safety';
import { scheduleIsOn } from '../src/modules/lighting/domain/photoperiod';

const now = new Date('2026-10-01T12:00:00Z');
function safe(overrides: Partial<IrrigationSafety> = {}): IrrigationSafety {
  return {
    now,
    amountMl: 150,
    nodeStatus: 'ONLINE',
    lastSeenAt: now,
    onlineTtlSeconds: 45,
    capabilities: ['irrigation.pump'],
    pump: { enabled: true },
    tank: { value: 80, timestamp: now },
    tankFreshnessSeconds: 60,
    tankMinimumPercent: 5,
    maxPerCycleMl: 250,
    maxPerDayMl: 1000,
    minimumIntervalSeconds: 10800,
    usedTodayMl: 0,
    lastIrrigationAt: null,
    pending: false,
    ...overrides,
  };
}
function errorCode(input: IrrigationSafety): string | undefined {
  try {
    assertIrrigationSafe(input);
    return undefined;
  } catch (error) {
    return error instanceof DomainError ? error.code : undefined;
  }
}
describe('Irrigation fail-safe policy', () => {
  it('allows a bounded request with fresh online presence and tank', () =>
    expect(() => assertIrrigationSafe(safe())).not.toThrow());
  it.each([
    [{ nodeStatus: 'OFFLINE' }, 'NODE_OFFLINE'],
    [{ lastSeenAt: new Date(now.getTime() - 46000) }, 'NODE_OFFLINE'],
    [{ lastSeenAt: new Date(now.getTime() + 1000) }, 'NODE_OFFLINE'],
    [{ capabilities: [] }, 'DEVICE_NOT_FOUND'],
    [{ pump: null }, 'DEVICE_NOT_FOUND'],
    [{ pump: { enabled: false } }, 'DEVICE_DISABLED'],
    [{ tank: null }, 'TANK_STATUS_UNKNOWN'],
    [{ tank: { value: 100, timestamp: new Date(now.getTime() - 61000) } }, 'TANK_STATUS_UNKNOWN'],
    [{ tank: { value: 0, timestamp: now } }, 'TANK_EMPTY'],
    [{ tank: { value: 5, timestamp: now } }, 'TANK_EMPTY'],
    [{ amountMl: 251 }, 'IRRIGATION_LIMIT_EXCEEDED'],
    [{ amountMl: Number.NaN }, 'IRRIGATION_LIMIT_EXCEEDED'],
    [{ amountMl: -1 }, 'IRRIGATION_LIMIT_EXCEEDED'],
    [{ usedTodayMl: 900 }, 'IRRIGATION_LIMIT_EXCEEDED'],
    [{ pending: true }, 'COMMAND_PENDING'],
    [{ lastIrrigationAt: new Date(now.getTime() - 1000) }, 'COOLDOWN_ACTIVE'],
  ] satisfies Array<[Partial<IrrigationSafety>, string]>)(
    'blocks unsafe state %j',
    (override, code) => expect(errorCode(safe(override))).toBe(code),
  );
  it('permits exactly the daily cap and cooldown boundary', () =>
    expect(() =>
      assertIrrigationSafe(
        safe({ usedTodayMl: 850, lastIrrigationAt: new Date(now.getTime() - 10800000) }),
      ),
    ).not.toThrow());
  it('uses a rolling 24h limit across midnight and DST', () =>
    expect(irrigationWindowStart(now).toISOString()).toBe('2026-09-30T12:00:00.000Z'));
  it('does not treat degraded or unknown presence as online', () => {
    expect(isNodeOnline('DEGRADED', now, now, 45)).toBe(false);
    expect(isNodeOnline('UNKNOWN', null, now, 45)).toBe(false);
  });
});
describe('Automation conditions', () => {
  it('triggers only below threshold after cooldown', () => {
    expect(automationMatches(39, 40, now, null, 60)).toBe(true);
    expect(automationMatches(40, 40, now, null, 60)).toBe(false);
    expect(automationMatches(10, 40, now, new Date(now.getTime() - 59000), 60)).toBe(false);
    expect(automationMatches(10, 40, now, new Date(now.getTime() - 60000), 60)).toBe(true);
    expect(automationMatches(Number.NaN, 40, now, null, 60)).toBe(false);
  });
});
describe('Lighting zoned schedule', () => {
  it('evaluates Europe/Berlin wall clock and exclusive end', () => {
    expect(scheduleIsOn(new Date('2026-10-01T04:00:00Z'), '06:00', '22:00', 'Europe/Berlin')).toBe(
      true,
    );
    expect(scheduleIsOn(new Date('2026-10-01T20:00:00Z'), '06:00', '22:00', 'Europe/Berlin')).toBe(
      false,
    );
  });
  it('handles a photoperiod crossing midnight', () => {
    expect(scheduleIsOn(now, '22:00', '06:00', 'Europe/Berlin')).toBe(false);
    expect(scheduleIsOn(new Date('2026-10-01T23:00:00Z'), '22:00', '06:00', 'Europe/Berlin')).toBe(
      true,
    );
  });
  it('handles DST and equal boundaries safely', () => {
    expect(scheduleIsOn(new Date('2026-10-25T05:00:00Z'), '06:00', '22:00', 'Europe/Berlin')).toBe(
      true,
    );
    expect(scheduleIsOn(now, '06:00', '06:00', 'Europe/Berlin')).toBe(false);
  });
});

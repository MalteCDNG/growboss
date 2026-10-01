import { describe, expect, it } from 'vitest';
import {
  commandResultSchema,
  commandSchema,
  lightScheduleSchema,
  parseTopic,
  profileSchema,
  telemetrySchema,
  topics,
  boardPinPolicy,
  defaultNodeHardware,
  nodeProvisionRequestSchema,
  hotspotConfigurationSchema,
} from './index';

describe('MQTT contracts', () => {
  const telemetry = {
    nodeId: 'GB-01',
    timestamp: '2026-10-01T13:21:00.000Z',
    readings: [{ deviceId: 'soil-01', measurement: 'soil_moisture', value: 47.3, unit: 'percent' }],
  };
  it('accepts documented telemetry', () =>
    expect(telemetrySchema.parse(telemetry)).toEqual(telemetry));
  it.each([NaN, Infinity, -1, 101])('rejects unsafe percentage %s', (value) =>
    expect(
      telemetrySchema.safeParse({ ...telemetry, readings: [{ ...telemetry.readings[0], value }] })
        .success,
    ).toBe(false),
  );
  it('rejects incorrect units and duplicate readings', () => {
    expect(
      telemetrySchema.safeParse({
        ...telemetry,
        readings: [{ ...telemetry.readings[0], unit: 'ml' }],
      }).success,
    ).toBe(false);
    expect(
      telemetrySchema.safeParse({
        ...telemetry,
        readings: [...telemetry.readings, ...telemetry.readings],
      }).success,
    ).toBe(false);
  });
  it('prevents topic injection', () => {
    expect(() => topics.commands('../GB-01/#')).toThrow();
    expect(parseTopic('growboss/nodes/+/commands')).toBeNull();
    expect(parseTopic('growboss/nodes/GB-01/telemetry')).toEqual({
      nodeKey: 'GB-01',
      kind: 'telemetry',
    });
  });
  it('requires bounded commands', () => {
    const base = { commandId: '00000000-0000-4000-8000-000000000001', type: 'irrigation.dispense' };
    expect(
      commandSchema.safeParse({ ...base, payload: { amountMl: 150, maxDurationSeconds: 45 } })
        .success,
    ).toBe(true);
    expect(commandSchema.safeParse({ ...base, payload: { amountMl: 150 } }).success).toBe(false);
    expect(
      commandSchema.safeParse({ ...base, payload: { amountMl: 150, maxDurationSeconds: 0 } })
        .success,
    ).toBe(false);
  });
  it('uses functional lighting command and completion identifiers', () => {
    const commandId = '00000000-0000-4000-8000-000000000001';
    const payload = { on: true, brightnessPercent: 80 };
    expect(commandSchema.parse({ commandId, type: 'lighting.set', payload }).type).toBe(
      'lighting.set',
    );
    expect(
      commandResultSchema.parse({
        commandId,
        type: 'lighting.set.completed',
        success: true,
        payload,
      }).type,
    ).toBe('lighting.set.completed');
  });
  it('rejects completion without measurements', () =>
    expect(
      commandResultSchema.safeParse({
        commandId: '00000000-0000-4000-8000-000000000001',
        type: 'irrigation.dispense.completed',
        success: true,
        payload: {},
      }).success,
    ).toBe(false));
  it('validates timezone and overnight light schedules', () => {
    const schedule = {
      enabled: true,
      startTime: '22:00',
      endTime: '06:00',
      brightnessPercent: 80,
      timezone: 'Europe/Berlin',
    };
    expect(lightScheduleSchema.safeParse(schedule).success).toBe(true);
    expect(lightScheduleSchema.safeParse({ ...schedule, timezone: 'invalid' }).success).toBe(false);
    expect(lightScheduleSchema.safeParse({ ...schedule, endTime: '22:00' }).success).toBe(false);
  });
});

describe('Node provisioning contracts', () => {
  const request = {
    requestId: '4f732137-dda8-4c33-99af-a412cf553001',
    displayName: 'Gewächshaus',
    board: 'esp32' as const,
    network: { mode: 'wifi' as const, ssid: 'Garten', password: 'testpassword' },
  };
  it('uses disabled board-specific hardware when no hardware is supplied', () => {
    for (const board of ['esp32', 'esp32c3', 'esp32s3'] as const) {
      const parsed = nodeProvisionRequestSchema.parse({ ...request, board });
      expect(parsed.hardware).toEqual(defaultNodeHardware(board));
      expect(Object.values(parsed.hardware).every((device) => !device.enabled)).toBe(true);
      expect(
        nodeProvisionRequestSchema.safeParse({
          ...request,
          board,
          hardware: defaultNodeHardware(board, true),
        }).success,
      ).toBe(true);
    }
  });
  it('rejects duplicate active pins, excluded output pins and wrong ADC pins', () => {
    const hardware = defaultNodeHardware('esp32', true);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        hardware: { ...hardware, light: { ...hardware.light, pin: hardware.pump.pin } },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        hardware: { ...hardware, pump: { ...hardware.pump, pin: 34 } },
      }).success,
    ).toBe(false);
    for (const board of ['esp32', 'esp32c3', 'esp32s3'] as const) {
      const configured = defaultNodeHardware(board, true);
      const invalidPin = Array.from({ length: 49 }, (_, pin) => pin).find(
        (pin) => !boardPinPolicy[board].sensors.includes(pin),
      )!;
      expect(
        nodeProvisionRequestSchema.safeParse({
          ...request,
          board,
          hardware: { ...configured, soil: { ...configured.soil, pin: invalidPin } },
        }).success,
      ).toBe(false);
    }
  });
  it('requires distinct calibration endpoints and a tank sensor for a pump', () => {
    const hardware = defaultNodeHardware('esp32', true);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        hardware: { ...hardware, soil: { ...hardware.soil, wetRaw: hardware.soil.dryRaw } },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        hardware: { ...hardware, tank: { ...hardware.tank, enabled: false } },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        hardware: { ...hardware, pump: { ...hardware.pump, flowMlPerSecond: 101 } },
      }).success,
    ).toBe(false);
  });
  it('requires Wi-Fi SSID, rejects oversized UTF-8 names and permits open Wi-Fi', () => {
    expect(
      nodeProvisionRequestSchema.safeParse({ ...request, network: { mode: 'wifi' } }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { mode: 'wifi', ssid: 'ä'.repeat(17) },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { mode: 'wifi', ssid: 'Garten', password: '' },
      }).success,
    ).toBe(true);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { mode: 'wifi', ssid: 'Garten', password: 'short' },
      }).success,
    ).toBe(false);
  });
  it('keeps hotspot credentials in the host agent and refuses URL-shaped MQTT hosts', () => {
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { mode: 'hotspot', password: 'testpassword' },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({ ...request, network: { mode: 'hotspot' } }).success,
    ).toBe(true);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { mode: 'hotspot', mqttHost: '192.168.1.10' },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { mode: 'hotspot', mqttPort: 1883 },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { ...request.network, mqttHost: 'mqtt://growboss.local' },
      }).success,
    ).toBe(false);
    expect(
      nodeProvisionRequestSchema.safeParse({
        ...request,
        network: { ...request.network, mqttHost: '999.999.999.999' },
      }).success,
    ).toBe(false);
    expect(hotspotConfigurationSchema.safeParse({ ssid: 'Growboss', password: '' }).success).toBe(
      false,
    );
  });
});

describe('plant profile contracts', () => {
  const profile = {
    key: 'tomato',
    name: 'Tomato',
    irrigation: {
      moisture: { targetMin: 40, targetMax: 65 },
      limits: { maxPerCycleMl: 250, minimumIntervalMinutes: 180, maxPerDayMl: 1000 },
    },
  };

  it('accepts irrigation-only profiles and validated optional modules', () => {
    expect(profileSchema.parse(profile)).toEqual(profile);
    const complete = {
      ...profile,
      lighting: { photoperiod: { start: '06:00', end: '22:00' }, brightnessPercent: 80 },
      climate: { temperature: { min: 18, max: 28 } },
    };
    expect(profileSchema.parse(complete)).toEqual(complete);
  });

  it('requires the functional irrigation limits shape', () => {
    expect(
      profileSchema.safeParse({
        ...profile,
        irrigation: { moisture: profile.irrigation.moisture },
      }).success,
    ).toBe(false);
  });

  it('rejects malformed optional lighting and climate fields', () => {
    expect(
      profileSchema.safeParse({
        ...profile,
        lighting: { photoperiod: { start: '25:00', end: '22:00' }, brightnessPercent: 80 },
      }).success,
    ).toBe(false);
    expect(
      profileSchema.safeParse({ ...profile, climate: { temperature: { min: 28, max: 18 } } })
        .success,
    ).toBe(false);
  });

  it('preserves additional future profile modules', () => {
    const extended = { ...profile, futureModule: { enabled: false } };
    expect(profileSchema.parse(extended)).toEqual(extended);
  });
});

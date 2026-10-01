import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { CommandResult } from '@growboss/contracts';
import { SimulatedNode } from './node';
import { parseOptions } from './options';

const options = () => parseOptions([], { MQTT_NODE_PASSWORD: 'test-only-password' });
const dispense = (amountMl = 100, maxDurationSeconds = 10) => ({
  commandId: randomUUID(),
  type: 'irrigation.dispense',
  payload: { amountMl, maxDurationSeconds },
});

function setup(overrides: Partial<ReturnType<typeof options>> = {}) {
  const results: CommandResult[] = [];
  const waits: number[] = [];
  const node = new SimulatedNode(
    { ...options(), ...overrides },
    async (_topic, payload) => {
      results.push(JSON.parse(payload) as CommandResult);
    },
    async (ms) => {
      waits.push(ms);
    },
  );
  return { node, results, waits };
}

describe('simulated ESP32 safety', () => {
  it('announces functional irrigation, lighting and climate capabilities', () => {
    const { node } = setup();
    expect(node.status().capabilities).toEqual([
      'irrigation.moisture',
      'irrigation.pump',
      'irrigation.water_level',
      'lighting.light',
      'climate.temperature',
      'climate.humidity',
    ]);
  });

  it('never runs malformed, unbounded or retained commands', async () => {
    const { node, waits } = setup();
    expect(await node.receive('bad JSON')).toBe(false);
    expect(await node.receive(JSON.stringify({ ...dispense(), type: 'pump.start' }))).toBe(false);
    expect(await node.receive(JSON.stringify(dispense(100, 0)))).toBe(false);
    expect(await node.receive(JSON.stringify(dispense()), true)).toBe(false);
    expect(waits).toHaveLength(0);
  });

  it('deduplicates QoS 1 retransmissions even while the pump is running', async () => {
    const { node, waits, results } = setup();
    const command = JSON.stringify(dispense());
    await Promise.all([node.receive(command), node.receive(command), node.receive(command)]);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(5000);
    expect(results).toHaveLength(3);
    expect(results.every((result) => result.success && result.payload.actualMl === 100)).toBe(true);
  });

  it('rejects empty tanks and node-local volume and duration limits', async () => {
    const empty = setup({ tankEmpty: true });
    await empty.node.receive(JSON.stringify(dispense()));
    expect(empty.results[0].payload.errorMessage).toBe('TANK_EMPTY');
    expect(empty.waits).toHaveLength(0);
    const bounded = setup();
    await bounded.node.receive(JSON.stringify(dispense(251)));
    await bounded.node.receive(JSON.stringify(dispense(100, 46)));
    expect(
      bounded.results.every(
        (result) => result.payload.errorMessage === 'IRRIGATION_LIMIT_EXCEEDED',
      ),
    ).toBe(true);
    expect(bounded.waits).toHaveLength(0);
  });

  it('serializes commands and applies a cooldown after the first dispense', async () => {
    const { node, results, waits } = setup();
    await Promise.all([
      node.receive(JSON.stringify(dispense())),
      node.receive(JSON.stringify(dispense())),
    ]);
    expect(results.map((result) => result.success)).toEqual([true, false]);
    expect(results[1].payload.errorMessage).toBe('COOLDOWN_ACTIVE');
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(5000);
  });

  it('limits runtime and reports partial volume on a timeout', async () => {
    const { node, results, waits } = setup();
    await node.receive(JSON.stringify(dispense(100, 1)));
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(1000);
    expect(results[0]).toMatchObject({
      success: false,
      payload: { actualMl: 20, errorMessage: 'PUMP_TIMEOUT' },
    });
  });

  it('expires queued commands before pump execution instead of executing stale requests', async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const results: CommandResult[] = [];
    try {
      const node = new SimulatedNode(
        { ...options(), cooldownSeconds: 0 },
        async (_topic, payload) => {
          results.push(JSON.parse(payload) as CommandResult);
        },
        async (ms) => {
          now += ms;
        },
      );
      await Promise.all([
        node.receive(JSON.stringify(dispense(100)), false, 5),
        node.receive(JSON.stringify(dispense(1)), false, 5),
      ]);
      expect(results[0].success).toBe(true);
      expect(results[1]).toMatchObject({
        success: false,
        payload: { actualMl: 0, errorMessage: 'COMMAND_EXPIRED' },
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('applies a rolling 24-hour local water limit independently of the backend', async () => {
    const { node, results } = setup({ cooldownSeconds: 0 });
    for (let index = 0; index < 4; index += 1)
      await node.receive(JSON.stringify(dispense(250, 20)));
    await node.receive(JSON.stringify(dispense(1)));
    expect(results.filter((result) => result.success)).toHaveLength(4);
    expect(results[4].payload.errorMessage).toBe('IRRIGATION_LIMIT_EXCEEDED');
  });

  it('interrupts a pump when the broker connection drops, even after reconnect', async () => {
    const results: CommandResult[] = [];
    const node = new SimulatedNode(
      options(),
      async (_topic, payload) => {
        results.push(JSON.parse(payload) as CommandResult);
      },
      async () => {
        node.stop();
        node.resume();
      },
    );
    await node.receive(JSON.stringify(dispense()));
    expect(results[0]).toMatchObject({
      success: false,
      payload: { errorMessage: 'NODE_OFFLINE', actualMl: 5 },
    });
  });

  it('accepts bounded light updates and returns their applied state', async () => {
    const { node, results } = setup();
    await node.receive(
      JSON.stringify({
        commandId: randomUUID(),
        type: 'lighting.set',
        payload: { on: true, brightnessPercent: 80 },
      }),
    );
    expect(results[0]).toMatchObject({
      type: 'lighting.set.completed',
      success: true,
      payload: { on: true, brightnessPercent: 80 },
    });
  });

  it('produces runtime-validated telemetry for all four seed sensors', () => {
    const { node } = setup({ tankEmpty: true });
    const telemetry = node.telemetry();
    expect(telemetry.nodeId).toBe('GB-01');
    expect(telemetry.readings.map((reading) => reading.deviceId)).toEqual([
      'soil-01',
      'temp-01',
      'humidity-01',
      'tank-01',
    ]);
    expect(telemetry.readings.find((reading) => reading.deviceId === 'tank-01')?.value).toBe(0);
  });
});

describe('simulator options', () => {
  it('rejects topic injections, missing credentials and invalid intervals', () => {
    expect(() => parseOptions(['--node', '../+'], { MQTT_NODE_PASSWORD: 'test' })).toThrow();
    expect(() => parseOptions([], {})).toThrow('MQTT_NODE_PASSWORD');
    expect(() => parseOptions(['--interval-ms', '0'], { MQTT_NODE_PASSWORD: 'test' })).toThrow();
  });
});

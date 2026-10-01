import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MqttService } from '../src/infrastructure/mqtt.service';
import { ConfigService } from '../src/infrastructure/config.service';
import { MetricsService } from '../src/infrastructure/metrics.service';
import { StructuredLogger } from '../src/common/logging';
import type { Command } from '@growboss/contracts';

const connect = vi.hoisted(() => vi.fn());
vi.mock('mqtt', () => ({ default: { connect } }));
class FakeClient extends EventEmitter {
  connected = true;
  readonly stored: { callback: (error?: Error) => void }[] = [];
  subscribe = vi.fn();
  publish = vi.fn(
    (_topic: string, _body: string, _options: unknown, callback: (error?: Error) => void) => {
      this.stored.push({ callback });
    },
  );
  endAsync = vi.fn(async () => {
    this.connected = false;
    for (const packet of this.stored.splice(0)) packet.callback(new Error('Connection closed'));
  });
}
const command: Command = {
  commandId: '00000000-0000-4000-8000-000000000300',
  type: 'irrigation.dispense',
  payload: { amountMl: 150, maxDurationSeconds: 45 },
};
function fixture() {
  const first = new FakeClient();
  const second = new FakeClient();
  connect.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const service = new MqttService(
    {
      value: {
        mqttUrl: 'mqtt://localhost:1883',
        mqttUsername: 'backend',
        mqttPassword: 'test-only',
      },
    } as ConfigService,
    { sent: { inc: vi.fn() } } as unknown as MetricsService,
    { event: vi.fn() } as unknown as StructuredLogger,
  );
  service.onModuleInit();
  return { service, first, second };
}
describe('MQTT commands never replay across a lost connection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connect.mockReset();
  });
  afterEach(() => vi.useRealTimers());
  it('publiziert frische Zeitkonfiguration mit Firmware-kompatiblem QoS1 ohne Retention oder Replay', async () => {
    const f = fixture();
    f.service.publishClock('GB-01');
    const [topic, payload, options] = f.first.publish.mock.calls[0]!;
    expect(topic).toBe('growboss/nodes/GB-01/config');
    expect(JSON.parse(payload)).toEqual({ timestamp: new Date().toISOString() });
    expect(options).toEqual({ qos: 1, retain: false, properties: { messageExpiryInterval: 5 } });
    f.first.emit('close');
    await vi.advanceTimersByTimeAsync(2000);
    f.second.emit('connect');
    expect(f.first.stored).toHaveLength(0);
    expect(f.second.publish).not.toHaveBeenCalled();
    await f.service.onModuleDestroy();
  });
  it('rejects pending publishes, clears the outgoing store and restores subscriptions on a fresh client', async () => {
    const f = fixture();
    f.service.subscribe(['growboss/nodes/+/status']);
    const pending = f.service.publishCommand('GB-01', command);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'MQTT_PUBLISH_FAILED' });
    f.first.emit('close');
    await rejected;
    expect(f.service.connected).toBe(false);
    expect(f.first.stored).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    f.second.emit('connect');
    expect(connect).toHaveBeenCalledTimes(2);
    expect(f.second.subscribe).toHaveBeenCalledWith(
      ['growboss/nodes/+/status'],
      { qos: 1 },
      expect.any(Function),
    );
    expect(f.second.publish).not.toHaveBeenCalled();
    await f.service.onModuleDestroy();
  });
  it('retires a connection with an unacknowledged command instead of retaining it for future delivery', async () => {
    const f = fixture();
    const pending = f.service.publishCommand('GB-01', command);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'MQTT_PUBLISH_FAILED' });
    await vi.advanceTimersByTimeAsync(5000);
    await rejected;
    expect(f.first.stored).toHaveLength(0);
    expect(f.service.connected).toBe(false);
    await f.service.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(10000);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

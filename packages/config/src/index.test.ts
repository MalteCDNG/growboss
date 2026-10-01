import { expect, it } from 'vitest';
import { getPlantProfile, loadConfig } from './index';
it('validates secrets, CORS and bounded timeout configuration', () => {
  expect(() => loadConfig({})).toThrow();
  expect(loadConfig({ MQTT_PASSWORD: 'test' }).apiPort).toBe(3001);
  expect(() => loadConfig({ MQTT_PASSWORD: 'test', CORS_ORIGINS: '*' })).toThrow();
  expect(() => loadConfig({ MQTT_PASSWORD: 'test', COMMAND_TIMEOUT_SECONDS: '10' })).toThrow();
});
it('rejects unknown profiles rather than silently applying irrigation defaults', () => {
  expect(getPlantProfile('tomato').irrigation.limits.maxPerCycleMl).toBe(250);
  expect(() => getPlantProfile('unknown')).toThrow();
  expect(() => getPlantProfile('toString')).toThrow();
});
it('exposes functional irrigation, lighting and climate profile modules', () => {
  const profile = getPlantProfile('tomato');
  expect(Object.keys(profile)).toEqual(['key', 'name', 'irrigation', 'lighting', 'climate']);
  expect(Object.keys(profile.irrigation)).toEqual(['moisture', 'limits']);
  expect(profile.lighting.photoperiod).toEqual({ start: '06:00', end: '22:00' });
  expect(profile.climate.temperature).toEqual({ min: 18, max: 28 });
});

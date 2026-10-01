import type { Plant } from './types';

export const measurements: Record<string, { label: string; unit: string; color: string }> = {
  soil_moisture: { label: 'Bodenfeuchte', unit: '%', color: '#3b7b5b' },
  temperature: { label: 'Temperatur', unit: '°C', color: '#bc793e' },
  humidity: { label: 'Luftfeuchtigkeit', unit: '%', color: '#617a6b' },
  water_level: { label: 'Wasserstand', unit: '%', color: '#627343' },
  ec: { label: 'EC', unit: 'mS/cm', color: '#886a9b' },
  ph: { label: 'pH-Wert', unit: '', color: '#8c7b53' },
};

export function latest(plant: Plant, measurement: string) {
  return plant.latestReadings
    .filter((reading) => reading.measurement === measurement)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
}

export function value(plant: Plant, measurement: string) {
  const reading = latest(plant, measurement);
  return reading
    ? `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(reading.value)} ${measurements[measurement]?.unit ?? reading.unit}`
    : '—';
}

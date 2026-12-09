import { latest } from './readings';
import type { Plant, Profile, Reading, Settings } from './types';

export function sensorFreshnessSeconds(settings: Settings | undefined) {
  const threshold = settings?.safety.sensorFreshnessSeconds;
  return typeof threshold === 'number' && threshold > 0 ? threshold : undefined;
}

export function plantImage(plant: Plant) {
  const species = plant.species.toLocaleLowerCase('de-DE');
  if (/tomat|solanum lycopersicum/.test(species))
    return { src: '/plants/tomato.webp', alt: 'Beispielbild einer Tomatenpflanze' };
  if (/basil|ocimum basilicum/.test(species))
    return { src: '/plants/basil.webp', alt: 'Beispielbild einer Basilikumpflanze' };
  if (/chili|chilli|paprika|pepper|capsicum/.test(species))
    return { src: '/plants/chili.webp', alt: 'Beispielbild einer Chilipflanze' };
  return { src: '/plants/plant.webp', alt: 'Allgemeines Pflanzen-Beispielbild' };
}

export function readingIsStale(reading: Reading | undefined, freshnessSeconds?: number) {
  return Boolean(
    reading &&
    freshnessSeconds !== undefined &&
    Date.now() - new Date(reading.timestamp).getTime() > freshnessSeconds * 1000,
  );
}

export function moistureAttention(
  plant: Plant,
  profile?: Profile,
  freshnessSeconds?: number,
): 'Zu trocken' | 'Zu feucht' | null {
  const soil = latest(plant, 'soil_moisture');
  if (
    !soil ||
    !profile ||
    plant.node?.status !== 'ONLINE' ||
    freshnessSeconds === undefined ||
    readingIsStale(soil, freshnessSeconds)
  )
    return null;
  const { targetMin, targetMax } = profile.irrigation.moisture;
  if (soil.value < targetMin) return 'Zu trocken';
  if (soil.value > targetMax) return 'Zu feucht';
  return null;
}

export function measurementTime(timestamp: string) {
  const date = new Date(timestamp);
  const today = date.toDateString() === new Date(Date.now()).toDateString();
  return new Intl.DateTimeFormat('de-DE', {
    ...(today ? {} : { day: '2-digit', month: '2-digit' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function measurementAge(timestamp: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(timestamp).getTime()) / 1000));
  if (seconds < 60) return `vor ${seconds} Sekunden`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `vor ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'}`;
  return `vom ${measurementTime(timestamp)}`;
}

import type { Irrigation } from './types';

export function isIrrigationActive(event: Irrigation) {
  return event.status === 'PENDING' || event.status === 'SENT';
}

export function activeIrrigation(history: Irrigation[] | undefined, lastEvent?: Irrigation | null) {
  const active = history?.find(isIrrigationActive);
  if (active) return active;
  if (!lastEvent || !isIrrigationActive(lastEvent)) return null;

  // The plant can still report an active event that the history already marks as finished.
  const finished = history?.some((event) => event.id === lastEvent.id);
  return finished ? null : lastEvent;
}

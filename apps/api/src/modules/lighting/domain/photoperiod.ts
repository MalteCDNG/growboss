export function scheduleIsOn(
  now: Date,
  startTime: string,
  endTime: string,
  timezone: string,
): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
  const time = `${hour}:${minute}`;
  if (startTime === endTime) return false;
  return startTime < endTime
    ? time >= startTime && time < endTime
    : time >= startTime || time < endTime;
}

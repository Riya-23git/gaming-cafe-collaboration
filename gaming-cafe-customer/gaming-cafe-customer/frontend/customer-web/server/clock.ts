import { localIsoDate } from '@gcs/shared';

/** "Today" and minute-of-day in the cafe's timezone, computed once on the server and shipped to the client. */
export function cafeClock(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return { today: localIsoDate(now, timeZone), nowMinute: h * 60 + m };
}

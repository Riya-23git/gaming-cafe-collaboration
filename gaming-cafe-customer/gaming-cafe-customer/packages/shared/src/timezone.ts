import { zonedParts } from './slots.js';

/** Offset of `timeZone` from UTC at `date`, in minutes (e.g. +330 for Asia/Kolkata). */
export function tzOffsetMinutes(date: Date, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

/** UTC instant for a local wall-clock time in `timeZone`. */
export function zonedTimeToUtc(isoDate: string, minuteOfDay: number, timeZone: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const guess = new Date(Date.UTC(y, m - 1, d, 0, minuteOfDay));
  const offset = tzOffsetMinutes(new Date(guess.getTime() - tzOffsetMinutes(guess, timeZone) * 60_000), timeZone);
  return new Date(guess.getTime() - offset * 60_000);
}

/** [start, end) UTC range of a local calendar day. */
export function zonedDayRange(isoDate: string, timeZone: string): { start: Date; end: Date } {
  const start = zonedTimeToUtc(isoDate, 0, timeZone);
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return { start, end: zonedTimeToUtc(next, 0, timeZone) };
}

export function localIsoDate(date: Date, timeZone: string): string {
  return zonedParts(date, timeZone).isoDate;
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

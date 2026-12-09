/**
 * Staff attendance rules (pure). Times are minutes after local midnight in the cafe's timezone.
 */

/** Minutes late at check-in: 0 within the grace period or when the member has no shift start time. */
export function lateMinutes(checkInMinuteOfDay: number, shiftStartMinute: number | null | undefined, graceMinutes: number): number {
  if (shiftStartMinute === null || shiftStartMinute === undefined) return 0;
  const late = checkInMinuteOfDay - shiftStartMinute;
  return late > graceMinutes ? late : 0;
}

/** Worked minutes between check-in and check-out (0 when still checked in or the times are inverted). */
export function workedMinutes(clockInAt: Date | string | null, clockOutAt: Date | string | null): number {
  if (!clockInAt || !clockOutAt) return 0;
  const ms = new Date(clockOutAt).getTime() - new Date(clockInAt).getTime();
  return ms > 0 ? Math.floor(ms / 60_000) : 0;
}

/** "09:30" → 570; null for empty input. Throws on an invalid time. */
export function hhmmToMinute(v: string | null | undefined): number | null {
  if (!v) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  if (!m) throw new RangeError('Use HH:MM');
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minuteToHhmm(m: number | null | undefined): string | null {
  if (m === null || m === undefined) return null;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

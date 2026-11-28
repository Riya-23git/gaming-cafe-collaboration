/**
 * Slot grid. Occupancy is always stored on a fixed 15-minute atomic grid (booking_slots),
 * independent of the tenant's customer-facing increment (15 or 30). Because 30 is a multiple
 * of 15, changing a tenant's increment never makes old and new bookings miss each other.
 */
export const ATOMIC_SLOT_MINUTES = 15;
const MINUTE_MS = 60_000;

export function isOnGrid(date: Date, incrementMinutes: number = ATOMIC_SLOT_MINUTES): boolean {
  return date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0 && date.getUTCMinutes() % incrementMinutes === 0;
}

/** Every atomic slot start covered by [startAt, startAt + durationMinutes). */
export function atomicSlotsFor(startAt: Date, durationMinutes: number): Date[] {
  if (!isOnGrid(startAt)) throw new RangeError('startAt must be aligned to the 15-minute grid');
  if (!Number.isInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes % ATOMIC_SLOT_MINUTES !== 0) {
    throw new RangeError('durationMinutes must be a positive multiple of 15');
  }
  const slots: Date[] = [];
  for (let m = 0; m < durationMinutes; m += ATOMIC_SLOT_MINUTES) {
    slots.push(new Date(startAt.getTime() + m * MINUTE_MS));
  }
  return slots;
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * MINUTE_MS);
}

export function rangesOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

export interface DurationRules {
  incrementMinutes: number;
  minMinutes: number;
  maxMinutes: number;
}

export function validateDuration(minutes: number, rules: DurationRules): string | null {
  if (!Number.isInteger(minutes)) return 'Duration must be a whole number of minutes';
  if (minutes % rules.incrementMinutes !== 0) return `Duration must be a multiple of ${rules.incrementMinutes} minutes`;
  if (minutes < rules.minMinutes) return `Minimum booking is ${rules.minMinutes} minutes`;
  if (minutes > rules.maxMinutes) return `Maximum booking is ${rules.maxMinutes} minutes`;
  return null;
}

/**
 * Local wall-clock parts for an instant in an IANA timezone (Asia/Kolkata by default).
 * Used for pricing windows (peak/off-peak) and weekday/weekend rules.
 */
export function zonedParts(date: Date, timeZone = 'Asia/Kolkata'): { isoDate: string; weekday: number; minuteOfDay: number } {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: weekdayMap[parts.weekday ?? ''] ?? 0,
    minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

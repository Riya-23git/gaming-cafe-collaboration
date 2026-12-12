/**
 * Each setup has its own slot length, set in admin → Setup management (stored in the setup's specifications as
 * slotMinutes). 30 → bookings in 30-minute seats; anything else → 1-hour seats.
 */
export type SlotLength = 30 | 60;
export function setupSlotMinutes(station: { specifications?: unknown } | null | undefined): SlotLength {
  const spec = station?.specifications;
  const v = spec && typeof spec === 'object' ? (spec as Record<string, unknown>).slotMinutes : undefined;
  return String(v) === '30' ? 30 : 60;
}

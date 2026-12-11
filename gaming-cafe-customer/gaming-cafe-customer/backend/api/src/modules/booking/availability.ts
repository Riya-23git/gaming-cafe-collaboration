import { addMinutes, atomicSlotsFor, quoteSession, validateDuration, zonedParts, zonedTimeToUtc, addDaysIso, type PricingRuleInput, type Quote } from '@gcs/shared';
import type { AvailabilityQuery } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { assertPlayersPriced, loadPriceList } from './price-list.js';

/**
 * Availability engine (read side). A station is free for [start, start+duration) when:
 *  - it is active, operational (status ACTIVE) and its branch is active,
 *  - it fits the party size and console filter,
 *  - the slot lies inside the branch's opening hours and the tenant's booking rules,
 *  - no booking_slots row exists for any of its 15-minute atomic slots,
 *  - no scheduled maintenance overlaps.
 * The write side (holds) in Phase 5 relies on the UNIQUE slot constraint, so this read is advisory but exact.
 */
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
type Hours = Record<string, Array<{ open: string; close: string }>>;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function withinOpeningHours(hours: Hours | null, weekday: number, startMinute: number, endMinute: number): boolean {
  const day = hours?.[DAY_KEYS[weekday]!] ?? [];
  return day.some((iv) => startMinute >= toMin(iv.open) && endMinute <= toMin(iv.close));
}

export interface AvailableStation {
  id: string;
  name: string;
  code: string;
  branchId: string;
  branchName: string;
  consoleType: string;
  maxPlayers: number;
  images: string[];
  screenSizeInches: string | null;
  screenType: string | null;
  quote: Quote;
}

export async function searchAvailability(q: AvailabilityQuery, now = new Date()) {
  const tenant = requireTenant();
  const tz = tenant.timezone;
  const rules = tenant.booking;
  const durationError = validateDuration(q.durationMinutes, { incrementMinutes: rules.slotIncrementMinutes, minMinutes: rules.minBookingMinutes, maxMinutes: rules.maxBookingMinutes });
  if (durationError) throw new AppError('VALIDATION_FAILED', durationError, [{ path: 'durationMinutes', message: durationError }]);
  if (q.startMinute % rules.slotIncrementMinutes !== 0) throw new AppError('VALIDATION_FAILED', `Start times are every ${rules.slotIncrementMinutes} minutes`);

  const startAt = zonedTimeToUtc(q.date, q.startMinute, tz);
  const endAt = addMinutes(startAt, q.durationMinutes);
  if (startAt <= now) throw new AppError('VALIDATION_FAILED', 'Choose a time in the future', [{ path: 'startMinute', message: 'In the past' }]);
  if (startAt > addMinutes(now, rules.maxAdvanceDays * 1440 + 1440)) throw new AppError('VALIDATION_FAILED', `Bookings open up to ${rules.maxAdvanceDays} days ahead`);
  const local = zonedParts(startAt, tz);
  const localEndMinute = local.minuteOfDay + q.durationMinutes; // same-day windows only

  const db = tenantDb();
  assertPlayersPriced(await loadPriceList(db), q.players);
  const stations = await db.station.findMany({
    where: {
      isActive: true,
      status: 'ACTIVE',
      branch: { isActive: true },
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(q.consoleType ? { consoleType: q.consoleType } : {}),
    },
    include: { branch: { select: { id: true, name: true, openingHours: true } } },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const open = stations.filter((s) => withinOpeningHours(s.branch.openingHours as Hours, local.weekday, local.minuteOfDay, localEndMinute));
  if (!open.length) return { startAt: startAt.toISOString(), endAt: endAt.toISOString(), available: [] as AvailableStation[], closed: stations.length > 0 };

  const slots = atomicSlotsFor(startAt, q.durationMinutes);
  const [taken, maintenance, pricingRules, holidays, priceList] = await Promise.all([
    db.bookingSlot.findMany({ where: { stationId: { in: open.map((s) => s.id) }, slotStart: { in: slots } }, select: { stationId: true } }),
    db.stationMaintenance.findMany({ where: { stationId: { in: open.map((s) => s.id) }, resolvedAt: null, startsAt: { lt: endAt }, OR: [{ endsAt: null }, { endsAt: { gt: startAt } }] }, select: { stationId: true } }),
    db.pricingRule.findMany({ where: { isActive: true } }),
    db.holiday.findMany({ where: { date: { gte: new Date(`${addDaysIso(q.date, -1)}T00:00:00Z`), lte: new Date(`${addDaysIso(q.date, 1)}T00:00:00Z`) } } }),
    loadPriceList(db),
  ]);
  const busy = new Set([...taken, ...maintenance].map((t) => t.stationId));
  const ruleInputs: PricingRuleInput[] = pricingRules.map((r) => ({ ...r, pricePerHour: r.pricePerHour.toFixed(2), extraPlayerPerHour: r.extraPlayerPerHour?.toFixed(2) ?? null }));
  const holidayInputs = holidays.map((h) => ({ date: h.date.toISOString().slice(0, 10), branchId: h.branchId }));

  const available: AvailableStation[] = open
    .filter((s) => !busy.has(s.id))
    .map((s) => ({
      id: s.id,
      name: s.name,
      code: s.code,
      branchId: s.branchId,
      branchName: s.branch.name,
      consoleType: s.consoleType,
      maxPlayers: s.maxPlayers,
      images: s.images as string[],
      screenSizeInches: s.screenSizeInches?.toFixed(1) ?? null,
      screenType: s.screenType,
      quote: quoteSession({
        priceList,
        station: { id: s.id, branchId: s.branchId, consoleType: s.consoleType, basePricePerHour: s.basePricePerHour.toFixed(2) },
        rules: ruleInputs,
        holidays: holidayInputs,
        startAt,
        durationMinutes: q.durationMinutes,
        players: q.players,
        timeZone: tz,
      }),
    }));
  return { startAt: startAt.toISOString(), endAt: endAt.toISOString(), available, closed: false };
}

/** Live board: what each station is doing right now and when it is next free. */
export async function liveBoard(now = new Date()) {
  const db = tenantDb();
  const stations = await db.station.findMany({
    where: { isActive: true, branch: { isActive: true } },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true, code: true, consoleType: true, status: true, branchId: true },
  });
  const ids = stations.map((s) => s.id);
  const [sessions, slotsNow, upcoming] = await Promise.all([
    db.gameSession.findMany({ where: { stationId: { in: ids }, status: { in: ['ACTIVE', 'PAUSED'] } }, select: { stationId: true, scheduledEndAt: true } }),
    db.bookingSlot.findMany({ where: { stationId: { in: ids }, slotStart: { lte: now, gt: addMinutes(now, -15) } }, select: { stationId: true } }),
    db.bookingSlot.findMany({ where: { stationId: { in: ids }, slotStart: { gt: now, lt: addMinutes(now, 180) } }, orderBy: { slotStart: 'asc' }, select: { stationId: true, slotStart: true } }),
  ]);
  const session = new Map(sessions.map((s) => [s.stationId, s.scheduledEndAt]));
  const bookedNow = new Set(slotsNow.map((s) => s.stationId));
  return {
    at: now.toISOString(),
    stations: stations.map((s) => {
      const state = s.status !== 'ACTIVE' ? 'MAINTENANCE' : session.has(s.id) || bookedNow.has(s.id) ? 'IN_USE' : 'FREE';
      const nextBooking = upcoming.find((u) => u.stationId === s.id)?.slotStart ?? null;
      return {
        id: s.id,
        name: s.name,
        code: s.code,
        consoleType: s.consoleType,
        branchId: s.branchId,
        state,
        freeAt: state === 'IN_USE' ? (session.get(s.id)?.toISOString() ?? null) : null,
        nextBookingAt: state === 'FREE' ? (nextBooking?.toISOString() ?? null) : null,
      };
    }),
  };
}

/**
 * Day schedule for the booking page timeline (read only). For each station on `date` (cafe time zone): its
 * opening hours that day and the 15-minute slots that are taken (booked / held) or under maintenance, as minutes
 * from local midnight. Nothing about who booked is exposed, only busy times, which the availability search
 * already reveals one slot at a time.
 */
export async function daySchedule(q: { date: string; branchId?: string | undefined }, now = new Date()) {
  const tenant = requireTenant();
  const tz = tenant.timezone;
  const rules = tenant.booking;
  const dayStart = zonedTimeToUtc(q.date, 0, tz);
  const dayEnd = zonedTimeToUtc(addDaysIso(q.date, 1), 0, tz);
  if (dayEnd <= addMinutes(now, -1440) || dayStart > addMinutes(now, rules.maxAdvanceDays * 1440 + 1440)) {
    throw new AppError('VALIDATION_FAILED', `Bookings open up to ${rules.maxAdvanceDays} days ahead`, [{ path: 'date', message: 'Out of range' }]);
  }
  const weekday = zonedParts(addMinutes(dayStart, 720), tz).weekday;

  const db = tenantDb();
  const stations = await db.station.findMany({
    where: { isActive: true, branch: { isActive: true }, ...(q.branchId ? { branchId: q.branchId } : {}) },
    include: { branch: { select: { openingHours: true } } },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const ids = stations.map((s) => s.id);
  const [taken, maintenance] = await Promise.all([
    db.bookingSlot.findMany({ where: { stationId: { in: ids }, slotStart: { gte: dayStart, lt: dayEnd } }, select: { stationId: true, slotStart: true } }),
    db.stationMaintenance.findMany({ where: { stationId: { in: ids }, resolvedAt: null, startsAt: { lt: dayEnd }, OR: [{ endsAt: null }, { endsAt: { gt: dayStart } }] }, select: { stationId: true, startsAt: true, endsAt: true } }),
  ]);
  const minuteOf = (d: Date) => Math.round((d.getTime() - dayStart.getTime()) / 60000);
  return {
    date: q.date,
    slotMinutes: 15,
    nowMinute: minuteOf(now),
    stations: stations.map((s) => ({
      id: s.id,
      name: s.name,
      code: s.code,
      consoleType: s.consoleType,
      branchId: s.branchId,
      maxPlayers: s.maxPlayers,
      // A station that is not ACTIVE (e.g. out of order) counts as busy all day.
      operational: s.status === 'ACTIVE',
      hours: ((s.branch.openingHours as Hours | null)?.[DAY_KEYS[weekday]!] ?? []).map((iv) => ({ open: toMin(iv.open), close: toMin(iv.close) })),
      busy: taken.filter((t) => t.stationId === s.id).map((t) => minuteOf(t.slotStart)).sort((a, b) => a - b),
      maintenance: maintenance
        .filter((m) => m.stationId === s.id)
        .map((m) => ({ from: Math.max(0, minuteOf(m.startsAt)), to: m.endsAt ? Math.min(1440, minuteOf(m.endsAt)) : 1440 })),
    })),
  };
}

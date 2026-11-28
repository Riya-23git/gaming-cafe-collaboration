import { addMinutes, atomicSlotsFor, zonedParts, zonedTimeToUtc } from '@gcs/shared';
import type { WaitlistJoinInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { withinOpeningHours } from '../booking/availability.js';
import { formatSlot } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { primaryOrigin } from '../public/seo-routes.js';

/**
 * Waitlist for a fully booked time. The sweep checks waiting entries every minute; when a matching station becomes
 * free for the whole requested time (a cancellation, an expired hold, an early end), the earliest entry is told on
 * WhatsApp with a link that opens the booking page for that time. Telling does not hold the slot: the first person
 * to book gets it, as at the counter. Entries expire when their time passes.
 */

const db = () => tenantDb();
export const MAX_WAITING_PER_CUSTOMER = 3;
type Hours = Record<string, Array<{ open: string; close: string }>>;

export async function joinWaitlist(userId: string, input: WaitlistJoinInput, now = new Date()) {
  const tz = requireTenant().timezone;
  const startAt = zonedTimeToUtc(input.date, input.startMinute, tz);
  if (startAt <= now) throw new AppError('VALIDATION_FAILED', 'Choose a time in the future', [{ path: 'startMinute', message: 'In the past' }]);
  if (input.startMinute % 15 || input.durationMinutes % 15) throw new AppError('VALIDATION_FAILED', 'Use 15-minute steps');
  let branchId = input.branchId ?? null;
  if (input.stationId) {
    const st = await db().station.findFirst({ where: { id: input.stationId, isActive: true } });
    if (!st) throw new AppError('NOT_FOUND', 'Station not found');
    branchId = st.branchId;
  }
  if (!branchId) branchId = (await db().branch.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id ?? null;
  if (!branchId) throw new AppError('NOT_FOUND', 'Branch not found');
  const waiting = await db().waitlist.count({ where: { userId, status: { in: ['WAITING', 'NOTIFIED'] }, desiredStartAt: { gt: now } } });
  if (waiting >= MAX_WAITING_PER_CUSTOMER) throw new AppError('CONFLICT', `You can be on at most ${MAX_WAITING_PER_CUSTOMER} waitlists at a time`);
  const dup = await db().waitlist.findFirst({ where: { userId, status: { in: ['WAITING', 'NOTIFIED'] }, desiredStartAt: startAt, stationId: input.stationId ?? null, consoleType: input.consoleType ?? null } });
  if (dup) return { id: dup.id, status: dup.status };
  const user = await db().user.findFirstOrThrow({ where: { id: userId }, select: { phone: true } });
  const w = await db().waitlist.create({
    data: { tenantId: requireTenantId(), userId, branchId, stationId: input.stationId ?? null, consoleType: input.consoleType ?? null, desiredStartAt: startAt, durationMinutes: input.durationMinutes, players: input.players, phone: user.phone, status: 'WAITING' },
  });
  await audit({ action: 'waitlist.joined', entityType: 'waitlist', entityId: w.id, after: { startAt, durationMinutes: input.durationMinutes } });
  return { id: w.id, status: w.status };
}

export async function leaveWaitlist(userId: string, id: string) {
  const r = await db().waitlist.updateMany({ where: { id, userId, status: { in: ['WAITING', 'NOTIFIED'] } }, data: { status: 'CANCELLED' } });
  if (!r.count) throw new AppError('NOT_FOUND', 'Waitlist entry not found');
  return { status: 'CANCELLED' };
}

/** A station that is free for the whole requested time, or null. */
async function freeStationFor(w: { branchId: string; stationId: string | null; consoleType: string | null; desiredStartAt: Date; durationMinutes: number; players: number }, claimed: Set<string>) {
  const tz = requireTenant().timezone;
  const end = addMinutes(w.desiredStartAt, w.durationMinutes);
  const branch = await db().branch.findFirst({ where: { id: w.branchId, isActive: true }, select: { openingHours: true } });
  if (!branch) return null;
  const local = zonedParts(w.desiredStartAt, tz);
  if (!withinOpeningHours(branch.openingHours as Hours, local.weekday, local.minuteOfDay, local.minuteOfDay + w.durationMinutes)) return null;
  const stations = await db().station.findMany({
    where: { branchId: w.branchId, isActive: true, status: 'ACTIVE', maxPlayers: { gte: w.players }, ...(w.stationId ? { id: w.stationId } : { consoleType: w.consoleType as never }) },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true },
  });
  const slots = atomicSlotsFor(w.desiredStartAt, w.durationMinutes);
  for (const s of stations) {
    const key = `${s.id}@${w.desiredStartAt.toISOString()}`;
    if (claimed.has(key)) continue;
    const [taken, maintenance] = await Promise.all([
      db().bookingSlot.count({ where: { stationId: s.id, slotStart: { in: slots } } }),
      db().stationMaintenance.count({ where: { stationId: s.id, resolvedAt: null, startsAt: { lt: end }, OR: [{ endsAt: null }, { endsAt: { gt: w.desiredStartAt } }] } }),
    ]);
    if (!taken && !maintenance) {
      claimed.add(key);
      return s;
    }
  }
  return null;
}

/**
 * Sweep step for one tenant: expire past entries, then tell the earliest waiting customers whose time is free now.
 * One entry per freed station-time, in order of joining.
 */
export async function processWaitlist(now = new Date()): Promise<{ notified: number; expired: number }> {
  const expired = await db().waitlist.updateMany({ where: { status: { in: ['WAITING', 'NOTIFIED'] }, desiredStartAt: { lte: now } }, data: { status: 'EXPIRED' } });
  const waiting = await db().waitlist.findMany({ where: { status: 'WAITING', desiredStartAt: { gt: addMinutes(now, 10) } }, orderBy: { createdAt: 'asc' }, take: 200 });
  const claimed = new Set<string>();
  let notified = 0;
  const origin = waiting.length ? await primaryOrigin() : '';
  const tz = requireTenant().timezone;
  for (const w of waiting) {
    const st = await freeStationFor(w, claimed);
    if (!st) continue;
    const moved = await db().waitlist.updateMany({ where: { id: w.id, status: 'WAITING' }, data: { status: 'NOTIFIED', notifiedAt: now } });
    if (!moved.count || !w.userId) continue;
    const local = zonedParts(w.desiredStartAt, tz);
    const link = `${origin}/book?date=${local.isoDate}&startMinute=${local.minuteOfDay}&durationMinutes=${w.durationMinutes}&players=${w.players}`;
    await notifyCustomer({ userId: w.userId, templateKey: 'waitlist_available', params: [st.name, formatSlot(w.desiredStartAt), link], title: 'A slot opened up', data: { waitlistId: w.id } });
    notified += 1;
  }
  return { notified, expired: expired.count };
}

/** Booking made for a time someone was waiting for → their entry is fulfilled. */
export async function markWaitlistConverted(userId: string, startAt: Date): Promise<void> {
  await db().waitlist.updateMany({ where: { userId, status: { in: ['WAITING', 'NOTIFIED'] }, desiredStartAt: startAt }, data: { status: 'CONVERTED' } });
}

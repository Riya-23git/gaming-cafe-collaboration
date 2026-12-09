import { randomBytes } from 'node:crypto';
import {
  addMinutes,
  addMoney,
  atomicSlotsFor,
  billableOvertimeMinutes,
  ceilToSlot,
  floorToSlot,
  needsWarning,
  pausedMinutes,
  validateDuration,
} from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { extendBooking, markNoShow } from '../booking/engine.js';
import { loadBookableStation, priceSession, type FoodLine } from '../booking/quote.js';
import { applyTransition, formatSlot, nextNumber, type Actor } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { emit } from '../../realtime/bus.js';
import { db, emitBooking, emitOrder, emitSession } from './common.js';
import { maybeAutoInvoice } from './invoices.js';
import { maybeRewardReferral } from '../growth/referrals.js';
import { createOrder, fireBookingOrders } from './orders.js';
import { alertKey, raiseSessionAlert } from './session-alerts.js';
import { cancelPendingExtension } from './session-extensions.js';

/**
 * Gaming sessions — what actually happens at the station. A session belongs to exactly one booking
 * (UNIQUE booking_id) and while it runs it holds `running_station_id`, so UNIQUE(tenant, running_station_id)
 * makes two running sessions on one station impossible, whatever the application does. Time on the station is
 * still reserved through booking_slots, so extensions and pause credit can never overlap the next booking.
 */

/** A session may start up to this many minutes before the booked start if the station is free. */
export const EARLY_START_MINUTES = 15;
/** Check-in (without starting) opens this long before the start. */
export const CHECK_IN_WINDOW_MINUTES = 60;

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const hhmm = (d: Date) => new Intl.DateTimeFormat('en-IN', { timeZone: requireTenant().timezone, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);

/** Finds a booking from the scanned QR (`GCS-BK:<token>`), a booking number or an id. */
export async function findBookingByCode(code: string) {
  const c = code.trim();
  const qr = /^GCS-BK:([A-Za-z0-9_-]{16,64})$/.exec(c);
  const where = qr ? { qrToken: qr[1]! } : /^[A-Za-z]{1,6}-\d{1,9}$/.test(c) ? { bookingNumber: c.toUpperCase() } : { id: c };
  const b = await db().booking.findFirst({ where, select: { id: true } });
  if (!b) throw new AppError('NOT_FOUND', qr ? 'This QR code does not match a booking at this cafe' : 'No booking with that number');
  return b.id;
}

/** Staff checks a customer in (QR or number). Optionally starts the session straight away. */
export async function checkIn(bookingId: string, actor: Actor, opts: { startSession: boolean; branchIds: string[] }, now = new Date()) {
  const b = await db().booking.findFirst({ where: { id: bookingId }, include: { station: { select: { name: true } } } });
  if (!b || !opts.branchIds.includes(b.branchId)) throw new AppError('NOT_FOUND', 'Booking not found');
  if (b.status === 'IN_PROGRESS') return { bookingId, status: b.status, alreadyRunning: true as const };
  if (b.status === 'HELD' || b.status === 'PENDING_PAYMENT') throw new AppError('CONFLICT', 'This booking is not confirmed yet: the payment is still pending');
  if (b.status !== 'CONFIRMED' && b.status !== 'CHECKED_IN') throw new AppError('CONFLICT', `This booking is ${b.status.toLowerCase().replace('_', ' ')}`);
  if (now >= b.endAt) throw new AppError('CONFLICT', 'This booking has already ended');
  if (now < addMinutes(b.startAt, -CHECK_IN_WINDOW_MINUTES)) throw new AppError('CONFLICT', `Too early: check-in opens at ${hhmm(addMinutes(b.startAt, -CHECK_IN_WINDOW_MINUTES))} (${formatSlot(b.startAt)} booking)`);
  if (b.status === 'CONFIRMED') {
    await db().$transaction(async (tx) => {
      const fresh = await tx.booking.findFirstOrThrow({ where: { id: bookingId } });
      if (fresh.status !== 'CONFIRMED') return;
      await applyTransition(tx, fresh, 'CHECK_IN', actor, { data: { checkedInAt: now }, reason: 'Checked in at the counter' });
    });
    await audit({ action: 'booking.checked_in', entityType: 'booking', entityId: bookingId });
  }
  if (!opts.startSession) {
    await emitBooking(bookingId);
    return { bookingId, status: 'CHECKED_IN', alreadyRunning: false as const };
  }
  const s = await startSession(bookingId, actor, now);
  return { bookingId, status: 'IN_PROGRESS', sessionId: s.sessionId, alreadyRunning: false as const };
}

/** Starts the session for a confirmed / checked-in booking. */
export async function startSession(bookingId: string, actor: Actor, now = new Date()) {
  const b = await db().booking.findFirst({ where: { id: bookingId }, include: { station: { select: { name: true, status: true } } } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  if (b.status !== 'CONFIRMED' && b.status !== 'CHECKED_IN') throw new AppError('CONFLICT', b.status === 'IN_PROGRESS' ? 'The session is already running' : `This booking is ${b.status.toLowerCase().replace('_', ' ')}`);
  if (now < addMinutes(b.startAt, -EARLY_START_MINUTES)) throw new AppError('CONFLICT', `The session can start from ${hhmm(addMinutes(b.startAt, -EARLY_START_MINUTES))}`);
  if (now >= b.endAt) throw new AppError('CONFLICT', 'The booked time is already over');
  if (b.station.status !== 'ACTIVE') throw new AppError('CONFLICT', `${b.station.name} is marked ${b.station.status.toLowerCase()}`);
  let sessionId: string;
  let fired: string[] = [];
  try {
    sessionId = await db().$transaction(async (tx) => {
      const fresh = await tx.booking.findFirstOrThrow({ where: { id: bookingId } });
      await applyTransition(tx, fresh, 'START_SESSION', actor, { data: { checkedInAt: fresh.checkedInAt ?? now, originalDurationMinutes: fresh.originalDurationMinutes ?? fresh.durationMinutes }, reason: 'Session started' });
      const s = await tx.gameSession.create({
        data: {
          tenantId: requireTenantId(),
          bookingId,
          branchId: b.branchId,
          stationId: b.stationId,
          userId: b.userId,
          status: 'ACTIVE',
          startedAt: now,
          scheduledEndAt: b.endAt,
          runningStationId: b.stationId,
          startedById: actor.type === 'STAFF' ? actor.id : null,
        },
      });
      await tx.sessionEvent.create({ data: { tenantId: requireTenantId(), sessionId: s.id, type: 'START', actorType: actor.type, actorId: actor.id, metadata: { scheduledEndAt: b.endAt.toISOString() } } });
      fired = await fireBookingOrders(tx, bookingId, now);
      return s.id;
    });
  } catch (err) {
    if (isUnique(err)) throw new AppError('CONFLICT', `${b.station.name} is still in use. End the running session first.`);
    throw err;
  }
  await audit({ action: 'session.started', entityType: 'session', entityId: sessionId, after: { bookingId } });
  await emitSession(sessionId);
  for (const o of fired) await emitOrder(o);
  await raiseSessionAlert('STARTED', bookingId, alertKey.started(sessionId));
  return { sessionId, scheduledEndAt: b.endAt.toISOString(), startedAt: now.toISOString() };
}

/* -------------------------------------------------------------- walk-ins -------------------------------------------- */

export interface WalkInInput {
  branchId: string;
  stationId: string;
  durationMinutes: number;
  players: number;
  userId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  food: FoodLine[];
  note?: string | null;
}

/**
 * Walk-in: a POS booking that starts now. The station is reserved on the 15-minute grid around the real play
 * time (start rounded down, end rounded up), so the slot guard still prevents overlaps; the customer is billed and
 * timed for exactly the minutes they asked for.
 */
export async function startWalkIn(input: WalkInInput, actor: Actor, now = new Date()) {
  const tenant = requireTenant();
  const rules = tenant.booking;
  const err = validateDuration(input.durationMinutes, { incrementMinutes: 15, minMinutes: Math.min(rules.minBookingMinutes, 30), maxMinutes: rules.maxBookingMinutes });
  if (err) throw new AppError('VALIDATION_FAILED', err, [{ path: 'durationMinutes', message: err }]);
  const playEnd = addMinutes(now, input.durationMinutes);
  const startAt = floorToSlot(now);
  const endAt = ceilToSlot(playEnd);
  const station = await loadBookableStation(db(), input.stationId, input.players, startAt, endAt);
  if (station.branchId !== input.branchId) throw new AppError('VALIDATION_FAILED', 'That station is at another branch');
  const running = await db().gameSession.findFirst({ where: { stationId: station.id, status: { in: ['ACTIVE', 'PAUSED'] } }, select: { id: true } });
  if (running) throw new AppError('CONFLICT', `${station.name} is in use right now`);
  const price = await priceSession(db(), station, startAt, input.durationMinutes, input.players);
  const foodSubtotal = input.food.length ? addMoney(...input.food.map((f) => f.lineTotal)) : '0.00';
  const reservedMinutes = (endAt.getTime() - startAt.getTime()) / 60_000;

  let ids: { bookingId: string; sessionId: string; orderId: string | null };
  try {
    ids = await db().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const bookingNumber = await nextNumber(tx, 'booking', 'BK');
      const b = await tx.booking.create({
        data: {
          tenantId,
          bookingNumber,
          userId: input.userId,
          branchId: station.branchId,
          stationId: station.id,
          status: 'HELD',
          source: 'POS',
          startAt,
          endAt,
          durationMinutes: reservedMinutes,
          originalDurationMinutes: input.durationMinutes,
          players: input.players,
          subtotal: price.subtotal,
          total: price.subtotal,
          advanceRequired: '0.00',
          pricingSnapshot: { kind: 'WALK_IN', session: price, sessionSubtotal: price.subtotal, playMinutes: input.durationMinutes, extensions: [] } as unknown as Prisma.InputJsonValue,
          qrToken: randomBytes(24).toString('base64url'),
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          notes: input.note ?? null,
        },
      });
      await tx.bookingSlot.createMany({ data: atomicSlotsFor(startAt, reservedMinutes).map((slotStart) => ({ tenantId, stationId: station.id, bookingId: b.id, slotStart })) });
      await tx.bookingStatusHistory.create({ data: { tenantId, bookingId: b.id, fromStatus: null, toStatus: 'HELD', actorType: actor.type, actorId: actor.id, reason: 'Walk-in at the counter' } });
      const row = { id: b.id, status: b.status, version: b.version };
      await applyTransition(tx, row, 'CONFIRM_WITHOUT_PAYMENT', actor, { data: { confirmedAt: now }, reason: 'Walk-in; paid at the counter' });
      await applyTransition(tx, row, 'START_SESSION', actor, { data: { checkedInAt: now }, reason: 'Walk-in session started' });
      const s = await tx.gameSession.create({
        data: { tenantId, bookingId: b.id, branchId: station.branchId, stationId: station.id, userId: input.userId, status: 'ACTIVE', startedAt: now, scheduledEndAt: playEnd, runningStationId: station.id, startedById: actor.type === 'STAFF' ? actor.id : null },
      });
      await tx.sessionEvent.create({ data: { tenantId, sessionId: s.id, type: 'START', actorType: actor.type, actorId: actor.id, metadata: { walkIn: true, minutes: input.durationMinutes } } });
      let orderId: string | null = null;
      if (input.food.length) {
        const o = await createOrder(tx, { branchId: station.branchId, bookingId: b.id, sessionId: s.id, userId: input.userId, source: 'POS', status: 'CONFIRMED', food: input.food, createdById: actor.id, now });
        orderId = o.id;
      }
      return { bookingId: b.id, sessionId: s.id, orderId };
    });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', `${station.name} is booked during that time. Pick a shorter session or another station.`, [{ path: 'stationId', message: 'Overlaps a booking' }]);
    throw e;
  }
  await audit({ action: 'session.walk_in', entityType: 'booking', entityId: ids.bookingId, after: { stationId: station.id, minutes: input.durationMinutes, sessionAmount: price.subtotal, foodAmount: foodSubtotal } });
  await emitSession(ids.sessionId);
  await emitBooking(ids.bookingId);
  if (ids.orderId) await emitOrder(ids.orderId);
  await raiseSessionAlert('STARTED', ids.bookingId, alertKey.started(ids.sessionId));
  return { ...ids, scheduledEndAt: playEnd.toISOString(), sessionAmount: price.subtotal, foodAmount: foodSubtotal };
}

/* ------------------------------------------------------- pause / resume / extend ------------------------------------ */

async function loadRunning(sessionId: string, branchIds: string[]) {
  const s = await db().gameSession.findFirst({ where: { id: sessionId }, include: { booking: true, station: { select: { name: true } } } });
  if (!s || !branchIds.includes(s.branchId)) throw new AppError('NOT_FOUND', 'Session not found');
  if (s.status === 'ENDED') throw new AppError('CONFLICT', 'This session has ended');
  return s;
}

export async function pauseSession(sessionId: string, actor: Actor, branchIds: string[], now = new Date()) {
  const ops = requireTenant().operations;
  if (!ops.allowSessionPause) throw new AppError('FORBIDDEN', 'Pausing sessions is turned off in cafe settings');
  const s = await loadRunning(sessionId, branchIds);
  if (s.status !== 'ACTIVE') throw new AppError('CONFLICT', 'The session is already paused');
  if (s.totalPausedSeconds >= ops.maxPauseMinutes * 60) throw new AppError('CONFLICT', `This session has used its ${ops.maxPauseMinutes} minutes of pause`);
  if (now >= s.scheduledEndAt) throw new AppError('CONFLICT', 'The session time is already up');
  await db().$transaction(async (tx) => {
    const moved = await tx.gameSession.updateMany({ where: { id: sessionId, status: 'ACTIVE' }, data: { status: 'PAUSED', pausedAt: now } });
    if (!moved.count) throw new AppError('CONFLICT', 'The session was just updated');
    await tx.sessionEvent.create({ data: { tenantId: requireTenantId(), sessionId, type: 'PAUSE', actorType: actor.type, actorId: actor.id } });
  });
  await emitSession(sessionId);
  return { status: 'PAUSED' };
}

/**
 * Resume: the paused minutes are added back to the end (within the cafe's pause allowance). The extra time must
 * be reserved on the station; if the next booking is in the way, only the time up to it is given back.
 */
export async function resumeSession(sessionId: string, actor: Actor, branchIds: string[], now = new Date()) {
  const ops = requireTenant().operations;
  const s = await loadRunning(sessionId, branchIds);
  if (s.status !== 'PAUSED' || !s.pausedAt) throw new AppError('CONFLICT', 'The session is not paused');
  const allowanceLeft = Math.max(0, ops.maxPauseMinutes - Math.floor(s.totalPausedSeconds / 60));
  const paused = pausedMinutes(s.pausedAt, now);
  const credit = Math.min(paused, allowanceLeft);
  let newEnd = addMinutes(s.scheduledEndAt, credit);
  let note: string | null = paused > credit ? `${paused - credit} paused minutes were over the ${ops.maxPauseMinutes}-minute allowance` : null;

  const tenantId = requireTenantId();
  const b = s.booking;
  const needEnd = ceilToSlot(newEnd);
  const extraSlots = needEnd > b.endAt ? atomicSlotsFor(b.endAt, (needEnd.getTime() - b.endAt.getTime()) / 60_000) : [];
  // Keep only the contiguous free run right after the booking.
  const free: Date[] = [];
  if (extraSlots.length) {
    const taken = await db().bookingSlot.findMany({ where: { stationId: s.stationId, slotStart: { in: extraSlots } }, select: { slotStart: true } });
    const takenSet = new Set(taken.map((t) => t.slotStart.getTime()));
    for (const slot of extraSlots) {
      if (takenSet.has(slot.getTime())) break;
      free.push(slot);
    }
    if (free.length < extraSlots.length) {
      const limit = free.length ? addMinutes(free[free.length - 1]!, 15) : b.endAt;
      if (newEnd > limit) {
        note = `Only time up to ${hhmm(limit)} could be added back: the station is booked next`;
        newEnd = limit < s.scheduledEndAt ? s.scheduledEndAt : limit;
      }
    }
  }
  try {
    await db().$transaction(async (tx) => {
      if (free.length) {
        await tx.bookingSlot.createMany({ data: free.map((slotStart) => ({ tenantId, stationId: s.stationId, bookingId: b.id, slotStart })) });
        const end = addMinutes(free[free.length - 1]!, 15);
        const moved = await tx.booking.updateMany({ where: { id: b.id, version: b.version }, data: { endAt: end, durationMinutes: b.durationMinutes + free.length * 15, version: { increment: 1 } } });
        if (!moved.count) throw new AppError('CONFLICT', 'The booking was just updated. Please try again.');
      }
      const moved = await tx.gameSession.updateMany({
        where: { id: sessionId, status: 'PAUSED' },
        data: { status: 'ACTIVE', pausedAt: null, scheduledEndAt: newEnd, totalPausedSeconds: { increment: Math.round((now.getTime() - s.pausedAt!.getTime()) / 1000) }, warningSentAt: null },
      });
      if (!moved.count) throw new AppError('CONFLICT', 'The session was just updated');
      await tx.sessionEvent.create({ data: { tenantId, sessionId, type: 'RESUME', minutesDelta: Math.round((newEnd.getTime() - s.scheduledEndAt.getTime()) / 60_000), actorType: actor.type, actorId: actor.id, metadata: { pausedMinutes: paused, note } } });
    });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', 'The station was just booked. Please resume again.');
    throw e;
  }
  await emitSession(sessionId);
  return { status: 'ACTIVE', scheduledEndAt: newEnd.toISOString(), note };
}

/** Extends a running session. Reuses the booking extension (slot insert → overlap fails, mandatory #9). */
export async function extendSession(sessionId: string, minutes: number, actor: Actor, branchIds: string[], preview: boolean, now = new Date()) {
  const s = await loadRunning(sessionId, branchIds);
  const r = await extendBooking(s.bookingId, minutes, actor, { now, preview });
  const scheduledEndAt = addMinutes(s.scheduledEndAt, minutes);
  if (r.preview) return { ...r, scheduledEndAt: scheduledEndAt.toISOString() };
  await db().$transaction(async (tx) => {
    await tx.gameSession.update({ where: { id: sessionId }, data: { scheduledEndAt, warningSentAt: null, timeUpAt: null } });
    await tx.sessionEvent.create({ data: { tenantId: requireTenantId(), sessionId, type: 'EXTEND', minutesDelta: minutes, amountDelta: r.extraAmount, actorType: actor.type, actorId: actor.id } });
  });
  await emitSession(sessionId);
  await emitBooking(s.bookingId);
  return { ...r, scheduledEndAt: scheduledEndAt.toISOString() };
}

/* ------------------------------------------------------------------- end -------------------------------------------- */

/** What ending the session now would cost (overtime), shown before staff confirm. */
export async function endPreview(sessionId: string, branchIds: string[], now = new Date()) {
  const s = await loadRunning(sessionId, branchIds);
  const effectiveEnd = s.status === 'PAUSED' && s.pausedAt ? s.pausedAt : now;
  const minutes = billableOvertimeMinutes(s.scheduledEndAt, effectiveEnd, requireTenant().operations.overtimeGraceMinutes);
  const station = await db().station.findFirstOrThrow({ where: { id: s.stationId } });
  const amount = minutes ? (await priceSession(db(), station, floorToSlot(s.scheduledEndAt), minutes, s.booking.players)).subtotal : '0.00';
  const earlyMinutes = effectiveEnd < s.scheduledEndAt ? Math.floor((s.scheduledEndAt.getTime() - effectiveEnd.getTime()) / 60_000) : 0;
  return { overtimeMinutes: minutes, overtimeAmount: amount, earlyMinutes, total: addMoney(s.booking.total.toFixed(2), amount) };
}

/**
 * Ends the session: bills overtime in 15-minute blocks past the grace period (unless waived with a reason),
 * completes the booking (which frees the remaining reserved slots when the customer leaves early).
 */
export async function endSession(sessionId: string, actor: Actor, branchIds: string[], opts: { waiveOvertime: boolean; reason?: string }, now = new Date()) {
  if (opts.waiveOvertime && !opts.reason) throw new AppError('VALIDATION_FAILED', 'Add a reason for waiving overtime', [{ path: 'reason', message: 'Required' }]);
  await loadRunning(sessionId, branchIds);
  // Extra time that was asked for but never started is not billed.
  await cancelPendingExtension(sessionId, actor, 'Session ended before the extra time started');
  const preview = await endPreview(sessionId, branchIds, now);
  const charged = opts.waiveOvertime ? '0.00' : preview.overtimeAmount;
  const s = await loadRunning(sessionId, branchIds);
  await db().$transaction(async (tx) => {
    const tenantId = requireTenantId();
    const pausedNow = s.status === 'PAUSED' && s.pausedAt ? Math.round((now.getTime() - s.pausedAt.getTime()) / 1000) : 0;
    const playedSeconds = Math.max(0, Math.round((now.getTime() - s.startedAt.getTime()) / 1000) - s.totalPausedSeconds - pausedNow);
    const moved = await tx.gameSession.updateMany({
      where: { id: sessionId, status: s.status },
      data: { status: 'ENDED', endedAt: now, pausedAt: null, runningStationId: null, overtimeMinutes: preview.overtimeMinutes, overtimeAmount: charged, endedById: actor.type === 'STAFF' ? actor.id : null, playedSeconds },
    });
    if (!moved.count) throw new AppError('CONFLICT', 'The session was just updated');
    if (preview.overtimeMinutes) {
      await tx.sessionEvent.create({ data: { tenantId, sessionId, type: 'OVERTIME', minutesDelta: preview.overtimeMinutes, amountDelta: charged, actorType: actor.type, actorId: actor.id, metadata: { waived: opts.waiveOvertime, reason: opts.reason ?? null, listed: preview.overtimeAmount } } });
    }
    await tx.sessionEvent.create({ data: { tenantId, sessionId, type: 'END', actorType: actor.type, actorId: actor.id, metadata: { earlyMinutes: preview.earlyMinutes } } });
    const b = await tx.booking.findFirstOrThrow({ where: { id: s.bookingId } });
    const snapshot = b.pricingSnapshot as Record<string, unknown>;
    await applyTransition(tx, b, 'COMPLETE', actor, {
      reason: preview.overtimeMinutes ? `Session ended (${preview.overtimeMinutes} min overtime${opts.waiveOvertime ? ', waived' : ''})` : 'Session ended',
      data: {
        completedAt: now,
        ...(Number(charged) > 0 ? { subtotal: addMoney(b.subtotal.toFixed(2), charged), total: addMoney(b.total.toFixed(2), charged) } : {}),
        pricingSnapshot: { ...snapshot, overtime: { minutes: preview.overtimeMinutes, amount: charged, waived: opts.waiveOvertime } } as Prisma.InputJsonValue,
      },
    });
    await tx.gameSession.update({ where: { id: sessionId }, data: { finalAmount: Number(charged) > 0 ? addMoney(b.total.toFixed(2), charged) : b.total.toFixed(2) } });
  });
  if (opts.waiveOvertime && preview.overtimeMinutes) await audit({ action: 'session.overtime_waived', entityType: 'session', entityId: sessionId, after: { minutes: preview.overtimeMinutes, amount: preview.overtimeAmount, reason: opts.reason } });
  await audit({ action: 'session.ended', entityType: 'session', entityId: sessionId, after: { overtimeMinutes: preview.overtimeMinutes, overtimeAmount: charged } });
  await emitSession(sessionId);
  await emitBooking(s.bookingId);
  // Already paid in full (prepaid online, or settled during play) → the invoice is issued now.
  const invoiceId = await maybeAutoInvoice({ bookingId: s.bookingId }, actor).catch(() => null);
  await maybeRewardReferral(s.bookingId).catch(() => false);
  await raiseSessionAlert('COMPLETED', s.bookingId, alertKey.completed(sessionId));
  return { bookingId: s.bookingId, overtimeMinutes: preview.overtimeMinutes, overtimeAmount: charged, invoiceId };
}

/* --------------------------------------------------------------- sweep steps ---------------------------------------- */

/** Five-minute warning: once per session (re-armed by extensions/resume). WhatsApp to the customer + floor alert. */
export async function warnSession(sessionId: string, now = new Date()): Promise<boolean> {
  const s = await db().gameSession.findFirst({ where: { id: sessionId }, include: { station: { select: { name: true } } } });
  if (!s || !needsWarning(s, now)) return false;
  const took = await db().gameSession.updateMany({ where: { id: sessionId, warningSentAt: null, status: 'ACTIVE' }, data: { warningSentAt: now } });
  if (!took.count) return false;
  await db().sessionEvent.create({ data: { tenantId: requireTenantId(), sessionId, type: 'WARNING_SENT', actorType: 'SYSTEM' } });
  emit({ type: 'session-warning', branchId: s.branchId, sessionId, stationId: s.stationId, stationName: s.station.name, endsAt: s.scheduledEndAt.toISOString() });
  if (s.userId) await notifyCustomer({ userId: s.userId, templateKey: 'session_ending', params: [s.station.name, hhmm(s.scheduledEndAt)], title: 'Your session ends soon', data: { bookingId: s.bookingId, sessionId } });
  return true;
}

/** Marks the moment a session runs past its end + grace (once), so the floor shows it and staff are alerted. */
export async function flagOvertime(sessionId: string, now = new Date()): Promise<boolean> {
  const s = await db().gameSession.findFirst({ where: { id: sessionId, status: 'ACTIVE' } });
  if (!s) return false;
  if (!billableOvertimeMinutes(s.scheduledEndAt, now, requireTenant().operations.overtimeGraceMinutes)) return false;
  const already = await db().sessionEvent.count({ where: { sessionId, type: 'OVERTIME' } });
  if (already) return false;
  await db().sessionEvent.create({ data: { tenantId: requireTenantId(), sessionId, type: 'OVERTIME', actorType: 'SYSTEM', metadata: { flagged: true } } });
  await emitSession(sessionId);
  return true;
}

/** Automatic no-show (when the cafe turned it on): confirmed, never checked in, start + grace has passed. */
export async function autoNoShow(bookingId: string, now = new Date()): Promise<boolean> {
  if (!requireTenant().operations.autoNoShow) return false;
  const b = await db().booking.findFirst({ where: { id: bookingId, status: 'CONFIRMED', checkedInAt: null } });
  if (!b || addMinutes(b.startAt, requireTenant().booking.graceMinutes) > now) return false;
  await markNoShow(bookingId, { type: 'SYSTEM', id: null }, now);
  return true;
}

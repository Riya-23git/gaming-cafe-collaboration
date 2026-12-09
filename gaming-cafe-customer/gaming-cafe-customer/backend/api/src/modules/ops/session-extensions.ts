import { addMinutes, atomicSlotsFor, ceilToSlot, compareMoney, subtractMoney } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { extendBooking } from '../booking/engine.js';
import type { Actor } from '../booking/state.js';
import { db, emitBooking, emitSession } from './common.js';
import { alertKey, clock, minutesLabel, raiseSessionAlert } from './session-alerts.js';

/**
 * "Continue session": extra time asked for when the countdown is over.
 *
 *  1. requestExtension: the time is reserved on the station and added to the bill at once (the same booking
 *     extension staff use, so it can never overlap the next booking). The row is REQUESTED and holds
 *     pending_key = session id: UNIQUE(tenant, pending_key) makes a second waiting extension impossible,
 *     so double clicks or two tabs cannot bill twice.
 *  2. startExtension (staff only, "START SESSION"): the countdown restarts for the extra minutes from now.
 *     The customer is never charged for the minutes spent waiting for staff.
 *  3. cancelPendingExtension: takes the reserved time and the amount off again (when the session is ended
 *     instead, or staff cancel it).
 * The booking's original duration is never overwritten: every extension is its own row with its own amount.
 */

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export async function requestExtension(sessionId: string, minutes: number, actor: Actor, opts: { userId?: string } = {}, now = new Date()) {
  const s = await db().gameSession.findFirst({ where: { id: sessionId, ...(opts.userId ? { userId: opts.userId } : {}) }, select: { id: true, bookingId: true, status: true, scheduledEndAt: true, booking: { select: { endAt: true } } } });
  if (!s) throw new AppError('NOT_FOUND', 'Session not found');
  if (s.status === 'ENDED') throw new AppError('CONFLICT', 'This session has already ended');
  if (s.status === 'PAUSED') throw new AppError('CONFLICT', 'The session is paused');
  if (actor.type === 'CUSTOMER' && now.getTime() < s.scheduledEndAt.getTime() - 60_000) throw new AppError('CONFLICT', 'You can add more time when your session time is over');
  const tenantId = requireTenantId();
  let ext: { id: string };
  try {
    ext = await db().sessionExtension.create({
      data: { tenantId, sessionId, bookingId: s.bookingId, minutes, amount: '0.00', previousEndAt: s.booking.endAt, pendingKey: sessionId, requestedBy: actor.type, requestedById: actor.id, requestedAt: now },
      select: { id: true },
    });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', 'More time has already been requested for this session. Please wait for the staff to start it.');
    throw e;
  }
  let r: Awaited<ReturnType<typeof extendBooking>>;
  try {
    r = await extendBooking(s.bookingId, minutes, actor, { now, ...(opts.userId ? { userId: opts.userId } : {}) });
  } catch (e) {
    await db().sessionExtension.deleteMany({ where: { id: ext.id } });
    throw e;
  }
  await db().$transaction(async (tx) => {
    await tx.sessionExtension.update({ where: { id: ext.id }, data: { amount: r.extraAmount, previousEndAt: addMinutes(new Date(r.endAt), -minutes) } });
    await tx.sessionEvent.create({ data: { tenantId, sessionId, type: 'EXTENSION_REQUESTED', minutesDelta: minutes, amountDelta: r.extraAmount, actorType: actor.type, actorId: actor.id, metadata: { extensionId: ext.id } } });
  });
  await audit({ action: 'session.extension_requested', entityType: 'session', entityId: sessionId, after: { extensionId: ext.id, minutes, amount: r.extraAmount, by: actor.type } });
  await raiseSessionAlert('EXTENSION_REQUESTED', s.bookingId, alertKey.extensionRequested(ext.id), { minutes, amount: r.extraAmount });
  await emitSession(sessionId);
  return { extensionId: ext.id, status: 'REQUESTED' as const, minutes, amount: r.extraAmount, total: r.total, balanceDue: r.balanceDue };
}

/** Withdraws the waiting extension of a session (if any): reserved time and amount come off the booking. */
export async function cancelPendingExtension(sessionId: string, actor: Actor, reason: string): Promise<boolean> {
  const ext = await db().sessionExtension.findFirst({ where: { sessionId, status: 'REQUESTED' } });
  if (!ext) return false;
  const tenantId = requireTenantId();
  const amount = ext.amount.toFixed(2);
  await db().$transaction(async (tx) => {
    const b = await tx.booking.findFirstOrThrow({ where: { id: ext.bookingId } });
    const newTotal = subtractMoney(b.total.toFixed(2), amount);
    const netPaid = subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2));
    if (compareMoney(netPaid, newTotal) > 0) throw new AppError('CONFLICT', 'The extra time is already paid for. Start the extension, or refund the payment first.');
    // The reserved time is only given back when nothing was added after it.
    const untouched = b.endAt.getTime() === addMinutes(ext.previousEndAt, ext.minutes).getTime();
    if (untouched) await tx.bookingSlot.deleteMany({ where: { bookingId: b.id, slotStart: { gte: ext.previousEndAt } } });
    const snapshot = b.pricingSnapshot as Record<string, unknown> & { extensions?: Array<{ minutes: number; amount: string }> };
    const list = [...(snapshot.extensions ?? [])];
    const idx = list.map((e) => `${e.minutes}:${e.amount}`).lastIndexOf(`${ext.minutes}:${amount}`);
    if (idx >= 0) list.splice(idx, 1);
    const moved = await tx.booking.updateMany({
      where: { id: b.id, version: b.version },
      data: {
        subtotal: subtractMoney(b.subtotal.toFixed(2), amount),
        total: newTotal,
        ...(untouched ? { endAt: ext.previousEndAt, durationMinutes: b.durationMinutes - ext.minutes } : {}),
        pricingSnapshot: { ...snapshot, extensions: list } as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
    if (!moved.count) throw new AppError('CONFLICT', 'The booking was just updated. Please try again.');
    const done = await tx.sessionExtension.updateMany({ where: { id: ext.id, status: 'REQUESTED' }, data: { status: 'CANCELLED', pendingKey: null, cancelledAt: new Date() } });
    if (!done.count) throw new AppError('CONFLICT', 'The extension was just started or cancelled');
    await tx.bookingStatusHistory.create({ data: { tenantId, bookingId: b.id, fromStatus: b.status, toStatus: b.status, actorType: actor.type, actorId: actor.id, reason: `Extension of ${ext.minutes} minutes cancelled: ${reason}`.slice(0, 500), metadata: { minutes: -ext.minutes, amount: `-${amount}` } } });
    await tx.sessionEvent.create({ data: { tenantId, sessionId, type: 'EXTENSION_CANCELLED', minutesDelta: -ext.minutes, amountDelta: `-${amount}`, actorType: actor.type, actorId: actor.id, metadata: { extensionId: ext.id, reason } } });
  });
  await audit({ action: 'session.extension_cancelled', entityType: 'session', entityId: sessionId, before: { minutes: ext.minutes, amount }, after: { reason } });
  await emitBooking(ext.bookingId);
  await emitSession(sessionId);
  return true;
}

/**
 * Staff press START SESSION on a session whose extra time is waiting: the countdown runs again for the extra
 * minutes, counted from now (or from the old end if it is not over yet). If the admin started it late, the
 * missing minutes are reserved on the station too (free of charge); if the next booking is in the way, the
 * extra time is cut short at that booking and the response says so.
 */
export async function startExtension(sessionId: string, actor: Actor, branchIds: string[], now = new Date()) {
  const s = await db().gameSession.findFirst({ where: { id: sessionId }, include: { booking: true, station: { select: { name: true, status: true } } } });
  if (!s || !branchIds.includes(s.branchId)) throw new AppError('NOT_FOUND', 'Session not found');
  if (s.status === 'ENDED') throw new AppError('CONFLICT', 'This session has ended');
  if (s.status === 'PAUSED') throw new AppError('CONFLICT', 'Resume the session first');
  const ext = await db().sessionExtension.findFirst({ where: { sessionId, status: 'REQUESTED' } });
  if (!ext) throw new AppError('CONFLICT', 'There is no extra time waiting to be started');
  if (s.station.status !== 'ACTIVE') throw new AppError('CONFLICT', `${s.station.name} is marked ${s.station.status.toLowerCase()}`);
  const from = now > s.scheduledEndAt ? now : s.scheduledEndAt;
  let newEnd = addMinutes(from, ext.minutes);
  const b = s.booking;
  const needEnd = ceilToSlot(newEnd);
  const extraSlots = needEnd > b.endAt ? atomicSlotsFor(b.endAt, (needEnd.getTime() - b.endAt.getTime()) / 60_000) : [];
  const free: Date[] = [];
  let note: string | null = null;
  if (extraSlots.length) {
    const taken = await db().bookingSlot.findMany({ where: { stationId: s.stationId, slotStart: { in: extraSlots } }, select: { slotStart: true } });
    const takenSet = new Set(taken.map((t) => t.slotStart.getTime()));
    for (const slot of extraSlots) {
      if (takenSet.has(slot.getTime())) break;
      free.push(slot);
    }
    if (free.length < extraSlots.length) {
      const limit = free.length ? addMinutes(free[free.length - 1]!, 15) : b.endAt;
      if (limit.getTime() - now.getTime() < 60_000) throw new AppError('CONFLICT', `${s.station.name} is booked next, so the extra time cannot start now. Cancel the extension or move the customer.`);
      if (newEnd > limit) {
        newEnd = limit;
        note = `Only time up to ${clock(limit)} could be given: ${s.station.name} is booked next`;
      }
    }
  }
  const tenantId = requireTenantId();
  try {
    await db().$transaction(async (tx) => {
      if (free.length) {
        await tx.bookingSlot.createMany({ data: free.map((slotStart) => ({ tenantId, stationId: s.stationId, bookingId: b.id, slotStart })) });
        const moved = await tx.booking.updateMany({ where: { id: b.id, version: b.version }, data: { endAt: addMinutes(free[free.length - 1]!, 15), durationMinutes: b.durationMinutes + free.length * 15, version: { increment: 1 } } });
        if (!moved.count) throw new AppError('CONFLICT', 'The booking was just updated. Please try again.');
      }
      const took = await tx.sessionExtension.updateMany({ where: { id: ext.id, status: 'REQUESTED' }, data: { status: 'APPROVED', pendingKey: null, startedAt: now, startedById: actor.type === 'STAFF' ? actor.id : null } });
      if (!took.count) throw new AppError('CONFLICT', 'The extra time was already started');
      const run = await tx.gameSession.updateMany({ where: { id: sessionId, status: 'ACTIVE' }, data: { scheduledEndAt: newEnd, timeUpAt: null, warningSentAt: null } });
      if (!run.count) throw new AppError('CONFLICT', 'The session was just updated');
      await tx.sessionEvent.create({ data: { tenantId, sessionId, type: 'EXTEND', minutesDelta: ext.minutes, amountDelta: ext.amount, actorType: actor.type, actorId: actor.id, metadata: { extensionId: ext.id, restartedAt: now.toISOString(), note } } });
    });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', 'The station was just booked. Please try again.');
    throw e;
  }
  await audit({ action: 'session.extension_started', entityType: 'session', entityId: sessionId, after: { extensionId: ext.id, minutes: ext.minutes, endsAt: newEnd.toISOString() } });
  await raiseSessionAlert('EXTENSION_STARTED', s.bookingId, alertKey.extensionStarted(ext.id), { minutes: Math.round((newEnd.getTime() - from.getTime()) / 60_000) });
  await emitSession(sessionId);
  if (free.length) await emitBooking(s.bookingId);
  return { sessionId, extensionId: ext.id, minutes: ext.minutes, scheduledEndAt: newEnd.toISOString(), note, label: minutesLabel(ext.minutes) };
}

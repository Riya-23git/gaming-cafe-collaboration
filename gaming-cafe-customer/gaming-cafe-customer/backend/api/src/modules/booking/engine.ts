import { randomBytes } from 'node:crypto';
import { addMinutes, addMoney, atomicSlotsFor, cancellationRefund, compareMoney, subtractMoney, zonedParts } from '@gcs/shared';
import type { BookingCreateInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { notifyCustomer } from '../messaging/notify.js';
import { razorpay, razorpayCredentials } from '../payments/razorpay.js';
import { balanceDue, refundBooking, syncProviderPayment } from '../payments/engine.js';
import { scheduleHoldExpiry } from './jobs.js';
import { emitBooking } from '../ops/common.js';
import { markWaitlistConverted } from '../growth/waitlist.js';
import { loadBookableStation, priceSession, buildQuote, type BookingQuote } from './quote.js';
import { searchAvailability, withinOpeningHours } from './availability.js';
import { afterConfirmed, applyTransition, formatSlot, nextNumber, pointsLedger, releaseResources, rupees, type Actor } from './state.js';

/**
 * Booking engine (write side). Double booking is impossible by construction: a reservation inserts its
 * 15-minute booking_slots rows inside the same transaction as the booking, and
 * UNIQUE(tenant_id, station_id, slot_start) rejects any overlap — whatever the application layer does.
 */

const db = () => tenantDb();
export const MAX_OPEN_HOLDS_PER_CUSTOMER = 3;
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
type Hours = Record<string, Array<{ open: string; close: string }>>;

export interface ReserveOptions {
  userId: string;
  actor: Actor;
  source: 'ONLINE' | 'ADMIN';
  /** Staff bookings are confirmed immediately and paid at the cafe. */
  confirmImmediately?: boolean;
  customerName?: string | null;
  now?: Date;
  /** The caller already checked the open-hold limit for the whole request (multi-slot booking). */
  holdLimitChecked?: boolean;
}

export async function reserveBooking(input: BookingCreateInput, opts: ReserveOptions): Promise<{ bookingId: string; status: string; quote: BookingQuote }> {
  const now = opts.now ?? new Date();
  const tenant = requireTenant();
  if (opts.source === 'ONLINE' && !opts.holdLimitChecked) {
    const open = await db().booking.count({ where: { userId: opts.userId, status: { in: ['HELD', 'PENDING_PAYMENT'] }, holdExpiresAt: { gt: now } } });
    if (open >= MAX_OPEN_HOLDS_PER_CUSTOMER) throw new AppError('CONFLICT', 'You already have slots on hold. Pay for or cancel them first.');
  }
  const quote = await buildQuote(db(), input, opts.userId, now, { staff: opts.source === 'ADMIN' });
  if (quote.coupon.status === 'INVALID') throw new AppError('VALIDATION_FAILED', quote.coupon.message, [{ path: 'couponCode', message: quote.coupon.message }]);
  if (input.redeemPoints > 0 && quote.loyalty.redeemed !== input.redeemPoints) {
    throw new AppError('VALIDATION_FAILED', `You can use up to ${quote.loyalty.redeemed} points on this booking`, [{ path: 'redeemPoints', message: 'Too many points' }]);
  }
  const user = await db().user.findFirstOrThrow({ where: { id: opts.userId }, select: { phone: true, name: true } });
  const startAt = new Date(quote.startAt);
  const zeroAdvance = compareMoney(quote.advanceRequired, '0.00') === 0;
  const confirmNow = opts.confirmImmediately || zeroAdvance;

  let bookingId: string;
  try {
    bookingId = await db().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const bookingNumber = await nextNumber(tx, 'booking', 'BK');
      const discountTotal = addMoney(quote.membershipDiscount, quote.couponDiscount, quote.loyalty.discount);
      const b = await tx.booking.create({
        data: {
          tenantId,
          bookingNumber,
          userId: opts.userId,
          branchId: quote.branchId,
          stationId: quote.stationId,
          couponId: quote.coupon.status === 'APPLIED' ? quote.coupon.couponId : null,
          status: 'HELD',
          source: opts.source,
          startAt,
          endAt: new Date(quote.endAt),
          durationMinutes: quote.durationMinutes,
          players: quote.players,
          subtotal: quote.subtotal,
          discountTotal,
          couponDiscount: quote.couponDiscount,
          loyaltyPointsRedeemed: quote.loyalty.redeemed,
          loyaltyDiscount: quote.loyalty.discount,
          membershipDiscount: quote.membershipDiscount,
          total: quote.total,
          advanceRequired: opts.confirmImmediately ? '0.00' : quote.advanceRequired,
          pricingSnapshot: quote as unknown as Prisma.InputJsonValue,
          holdExpiresAt: confirmNow ? null : addMinutes(now, tenant.booking.holdMinutes),
          qrToken: randomBytes(24).toString('base64url'),
          customerName: opts.customerName ?? user.name,
          customerPhone: user.phone,
          notes: input.notes ?? null,
        },
      });
      // The double-booking guard: any overlapping slot violates UNIQUE(tenant, station, slot_start).
      await tx.bookingSlot.createMany({ data: atomicSlotsFor(startAt, quote.durationMinutes).map((slotStart) => ({ tenantId, stationId: quote.stationId, bookingId: b.id, slotStart })) });
      await tx.bookingStatusHistory.create({ data: { tenantId, bookingId: b.id, fromStatus: null, toStatus: 'HELD', actorType: opts.actor.type, actorId: opts.actor.id } });

      if (quote.coupon.status === 'APPLIED') {
        const c = await tx.coupon.findFirstOrThrow({ where: { id: quote.coupon.couponId } });
        const took = await tx.coupon.updateMany({ where: { id: c.id, isActive: true, ...(c.usageLimit !== null ? { usedCount: { lt: c.usageLimit } } : {}) }, data: { usedCount: { increment: 1 } } });
        if (!took.count) throw new AppError('CONFLICT', 'This code has just been fully used', [{ path: 'couponCode', message: 'Fully used' }]);
        await tx.couponRedemption.create({ data: { tenantId, couponId: c.id, userId: opts.userId, bookingId: b.id, amount: quote.couponDiscount } });
      }
      if (quote.membership && quote.membership.minutesCovered > 0) {
        // Included hours are taken atomically: the membership must still have them.
        const hours = (quote.membership.minutesCovered / 60).toFixed(2);
        const took = await tx.userMembership.updateMany({ where: { id: quote.membership.id, status: 'ACTIVE', hoursRemaining: { gte: hours } }, data: { hoursRemaining: { decrement: hours } } });
        if (!took.count) throw new AppError('CONFLICT', 'Your membership hours changed. Please review your booking.', [{ path: 'useMembershipHours', message: 'Hours changed' }]);
        await tx.booking.update({ where: { id: b.id }, data: { userMembershipId: quote.membership.id, membershipMinutesUsed: quote.membership.minutesCovered } });
      }
      if (quote.loyalty.redeemed > 0) {
        const ok = await pointsLedger(tx, opts.userId, -quote.loyalty.redeemed, 'REDEEM', b.id, `Redeemed on booking ${bookingNumber}`);
        if (!ok) throw new AppError('CONFLICT', 'Your points balance changed. Please review your booking.', [{ path: 'redeemPoints', message: 'Balance changed' }]);
      }
      if (quote.food.length) {
        const orderNumber = await nextNumber(tx, 'order', 'OD');
        const order = await tx.order.create({
          data: { tenantId, orderNumber, userId: opts.userId, branchId: quote.branchId, bookingId: b.id, status: 'PENDING', source: 'ONLINE', subtotal: quote.foodSubtotal, total: quote.foodSubtotal, notes: `Pre-order with booking ${bookingNumber}` },
        });
        for (const f of quote.food) {
          await tx.orderItem.create({ data: { tenantId, orderId: order.id, menuItemId: f.menuItemId, nameSnapshot: f.name, unitPrice: f.unitPrice, quantity: f.quantity, taxRatePercent: f.taxRatePercent, lineTotal: f.lineTotal } });
          const item = await tx.menuItem.findFirstOrThrow({ where: { id: f.menuItemId }, select: { trackInventory: true, name: true } });
          if (!item.trackInventory) continue;
          const took = await tx.menuItem.updateMany({ where: { id: f.menuItemId, stockQuantity: { gte: f.quantity } }, data: { stockQuantity: { decrement: f.quantity } } });
          if (!took.count) throw new AppError('CONFLICT', `${item.name} just sold out`, [{ path: 'food', message: f.menuItemId }]);
          const after = await tx.menuItem.findFirstOrThrow({ where: { id: f.menuItemId }, select: { stockQuantity: true } });
          await tx.inventoryLog.create({ data: { tenantId, menuItemId: f.menuItemId, orderId: order.id, type: 'SALE', quantityDelta: -f.quantity, balanceAfter: after.stockQuantity, reason: `Order ${orderNumber} (booking ${bookingNumber})` } });
        }
      }
      if (confirmNow) {
        await applyTransition(tx, { id: b.id, status: 'HELD', version: b.version }, 'CONFIRM_WITHOUT_PAYMENT', opts.source === 'ADMIN' ? opts.actor : { type: 'SYSTEM', id: null }, {
          data: { confirmedAt: now },
          reason: opts.confirmImmediately ? 'Booked by staff; payment at the cafe' : 'No advance payment required',
        });
      }
      return b.id;
    });
  } catch (err) {
    if (isUnique(err)) throw await slotTakenError(input, quote.stationId, quote.branchId, now);
    throw err;
  }

  if (confirmNow) await afterConfirmed(bookingId);
  else await scheduleHoldExpiry(bookingId, addMinutes(now, tenant.booking.holdMinutes));
  await audit({ action: 'booking.created', entityType: 'booking', entityId: bookingId, after: { source: opts.source, total: quote.total, status: confirmNow ? 'CONFIRMED' : 'HELD' } });
  await emitBooking(bookingId);
  await markWaitlistConverted(opts.userId, startAt).catch(() => undefined);
  return { bookingId, status: confirmNow ? 'CONFIRMED' : 'HELD', quote };
}

/**
 * Releases an unpaid hold whose time is up (BullMQ delayed job + DB sweep both call this; idempotent).
 * For a booking waiting on Razorpay, the order is checked first so a captured payment confirms it instead.
 */
/**
 * The setup (station) is already booked for part of the requested time. Each setup has its own slots, so the other
 * setups that are free for the WHOLE requested window (same date, start, duration and players; open, not under
 * maintenance) are offered by name. Only genuinely free setups are listed; none free → ask for another time.
 */
export interface SetupAlternative { id: string; name: string; consoleType: string; total: string }
export function slotTakenMessage(alternatives: Array<{ name: string }>): string {
  if (!alternatives.length) return 'This time slot is already booked. No other setups are available for the selected time. Please choose another time.';
  const names = alternatives.map((a) => a.name);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]!}`;
  return `This time slot is already booked. Please select another setup (${list}).`;
}
/** Setups free for the whole window, other than `exclude` (same rules as the customer availability search). */
export async function freeAlternatives(
  q: { date: string; startMinute: number; durationMinutes: number; players: number; branchId: string },
  exclude: string[],
  now = new Date(),
): Promise<SetupAlternative[]> {
  try {
    const r = await searchAvailability(q, now);
    return r.available.filter((s) => !exclude.includes(s.id)).map((s) => ({ id: s.id, name: s.name, consoleType: s.consoleType, total: s.quote.subtotal }));
  } catch {
    return []; // e.g. a walk-in whose start has passed: no suggestions, the plain message still applies
  }
}
async function slotTakenError(input: BookingCreateInput, stationId: string, branchId: string, now: Date): Promise<AppError> {
  const alternatives = await freeAlternatives({ date: input.date, startMinute: input.startMinute, durationMinutes: input.durationMinutes, players: input.players, branchId }, [stationId], now);
  return new AppError('CONFLICT', slotTakenMessage(alternatives), [{ path: 'startMinute', message: 'Slot taken', alternatives }]);
}

export async function expireHold(bookingId: string, now = new Date()): Promise<'EXPIRED' | 'CONFIRMED' | 'SKIPPED'> {
  const b = await db().booking.findFirst({ where: { id: bookingId } });
  if (!b || (b.status !== 'HELD' && b.status !== 'PENDING_PAYMENT') || !b.holdExpiresAt || b.holdExpiresAt > now) return 'SKIPPED';
  if (b.status === 'PENDING_PAYMENT') {
    const creds = await razorpayCredentials();
    const pending = await db().payment.findMany({ where: { bookingId, provider: 'RAZORPAY', status: { in: ['CREATED', 'PENDING', 'FAILED'] }, providerOrderId: { not: null } } });
    for (const p of creds ? pending : []) {
      try {
        const { items } = await razorpay.orderPayments(creds!, p.providerOrderId!);
        const paid = items.find((i) => i.status === 'captured' || i.status === 'authorized');
        if (paid) {
          const r = await syncProviderPayment(p.id, paid, { type: 'SYSTEM', id: null });
          if (r.bookingStatus === 'CONFIRMED') return 'CONFIRMED';
        }
      } catch (err) {
        logger.warn({ bookingId, err: (err as Error).message }, 'could not check Razorpay order before expiring hold');
      }
    }
  }
  const expired = await db().$transaction(async (tx) => {
    const fresh = await tx.booking.findFirstOrThrow({ where: { id: bookingId } });
    if ((fresh.status !== 'HELD' && fresh.status !== 'PENDING_PAYMENT') || !fresh.holdExpiresAt || fresh.holdExpiresAt > now) return false;
    await applyTransition(tx, fresh, 'HOLD_EXPIRED', { type: 'SYSTEM', id: null }, { reason: 'Hold expired before payment' });
    await releaseResources(tx, bookingId, 'hold expired');
    return true;
  });
  if (expired) await emitBooking(bookingId);
  return expired ? 'EXPIRED' : 'SKIPPED';
}

/** What a customer would get back if they cancelled now (shown before confirming). */
export function cancellationPreview(b: { status: string; startAt: Date; amountPaid: { toFixed(n: number): string }; amountRefunded: { toFixed(n: number): string } }, now = new Date()) {
  const rules = requireTenant().booking;
  if (b.status === 'HELD' || b.status === 'PENDING_PAYMENT') return { allowed: true, refund: '0.00', percent: 0, beforeCutoff: true, cutoffMinutes: rules.cancellationCutoffMinutes };
  if (b.status !== 'CONFIRMED') return { allowed: false, refund: '0.00', percent: 0, beforeCutoff: false, cutoffMinutes: rules.cancellationCutoffMinutes };
  const r = cancellationRefund({ cutoffMinutes: rules.cancellationCutoffMinutes, refundPercent: rules.cancellationRefundPercent }, b.startAt, now, b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2));
  return { allowed: r.allowed, refund: r.amount, percent: r.percent, beforeCutoff: r.beforeCutoff, cutoffMinutes: rules.cancellationCutoffMinutes };
}

export async function cancelBooking(
  bookingId: string,
  actor: Actor,
  input: { reason?: string; refundAmount?: string; refundTo?: 'ORIGINAL' | 'WALLET'; userId?: string },
  now = new Date(),
): Promise<{ status: string; refunded: string }> {
  const b = await db().booking.findFirst({ where: { id: bookingId, ...(input.userId ? { userId: input.userId } : {}) } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  let refund = '0.00';
  if (actor.type === 'CUSTOMER') {
    const preview = cancellationPreview(b, now);
    if (!preview.allowed) throw new AppError('CONFLICT', b.status === 'CONFIRMED' ? 'This session has already started and can no longer be cancelled online' : `This booking is ${b.status.toLowerCase().replace('_', ' ')}`);
    refund = preview.refund;
  } else {
    refund = input.refundAmount ?? '0.00';
    const refundable = subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2));
    if (compareMoney(refund, refundable) > 0) throw new AppError('VALIDATION_FAILED', `At most ${rupees(refundable)} can be refunded`, [{ path: 'refundAmount', message: 'Too much' }]);
  }
  const reason = input.reason?.trim() || (actor.type === 'CUSTOMER' ? 'Cancelled by customer' : 'Cancelled by cafe');

  await db().$transaction(async (tx) => {
    const fresh = await tx.booking.findFirstOrThrow({ where: { id: bookingId } });
    await applyTransition(tx, fresh, 'CANCEL', actor, { reason, data: { cancelledAt: now, cancelReason: reason.slice(0, 500), holdExpiresAt: null }, metadata: { refund } });
    await releaseResources(tx, bookingId, 'cancelled');
    // Points earned on this booking are taken back (to the extent the customer still has them).
    const earned = await tx.loyaltyTransaction.aggregate({ where: { bookingId, type: 'EARN' }, _sum: { points: true } });
    const reversed = await tx.loyaltyTransaction.aggregate({ where: { bookingId, type: 'REVERSAL', points: { lt: 0 } }, _sum: { points: true } });
    const toReverse = (earned._sum.points ?? 0) + (reversed._sum.points ?? 0);
    if (toReverse > 0 && fresh.userId) {
      const u = await tx.user.findFirstOrThrow({ where: { id: fresh.userId }, select: { loyaltyPoints: true } });
      await pointsLedger(tx, fresh.userId, -Math.min(toReverse, u.loyaltyPoints), 'REVERSAL', bookingId, `Points earned on ${fresh.bookingNumber} reversed (cancelled)`);
    }
  });
  if (compareMoney(refund, '0.00') > 0) await refundBooking(bookingId, refund, reason, input.refundTo ?? 'ORIGINAL', actor, `cancel-${bookingId}`);
  if (b.userId && (b.status === 'CONFIRMED' || b.status === 'CHECKED_IN')) {
    await notifyCustomer({ userId: b.userId, templateKey: 'booking_cancelled', params: [b.bookingNumber], title: `Booking ${b.bookingNumber} cancelled`, data: { bookingId } });
  }
  await audit({ action: 'booking.cancelled', entityType: 'booking', entityId: bookingId, before: { status: b.status }, after: { reason, refund, by: actor.type } });
  await emitBooking(bookingId);
  return { status: 'CANCELLED', refunded: refund };
}

/**
 * Extends a confirmed or running booking. The extra 15-minute slots are inserted in one transaction, so an
 * extension that would overlap the next reservation fails on the UNIQUE constraint (mandatory #9).
 */
export async function extendBooking(bookingId: string, minutes: number, actor: Actor, opts: { userId?: string; now?: Date; preview?: boolean } = {}) {
  const now = opts.now ?? new Date();
  const rules = requireTenant().booking;
  if (!rules.allowExtensions) throw new AppError('FORBIDDEN', 'This cafe does not allow extensions');
  const b = await db().booking.findFirst({ where: { id: bookingId, ...(opts.userId ? { userId: opts.userId } : {}) }, include: { station: { include: { branch: { select: { openingHours: true } } } } } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  if (!['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'].includes(b.status)) throw new AppError('CONFLICT', 'Only confirmed or running bookings can be extended');
  // A running session may be extended while in overtime (the booked time is over but the customer is still playing).
  if (b.endAt <= now && b.status !== 'IN_PROGRESS') throw new AppError('CONFLICT', 'This booking has already ended');
  if (minutes % rules.slotIncrementMinutes !== 0) throw new AppError('VALIDATION_FAILED', `Extend in steps of ${rules.slotIncrementMinutes} minutes`, [{ path: 'minutes', message: 'Off the grid' }]);
  const snapshot = b.pricingSnapshot as { extensions?: Array<{ minutes: number; amount: string; at: string }> };
  const already = (snapshot.extensions ?? []).reduce((s, e) => s + e.minutes, 0);
  if (already + minutes > rules.maxExtensionMinutes) throw new AppError('VALIDATION_FAILED', `Extensions are limited to ${rules.maxExtensionMinutes} minutes per booking`, [{ path: 'minutes', message: 'Over the limit' }]);
  if (b.durationMinutes + minutes > rules.maxBookingMinutes) throw new AppError('VALIDATION_FAILED', `A booking can be at most ${rules.maxBookingMinutes} minutes`);
  const newEnd = addMinutes(b.endAt, minutes);
  const local = zonedParts(b.startAt, requireTenant().timezone);
  if (!withinOpeningHours(b.station.branch.openingHours as Hours, local.weekday, local.minuteOfDay, local.minuteOfDay + b.durationMinutes + minutes)) {
    throw new AppError('VALIDATION_FAILED', 'The cafe closes before that time');
  }
  await loadBookableStationForExtension(b.stationId, b.endAt, newEnd);
  const extra = await priceSession(db(), b.station, b.endAt, minutes, b.players);
  if (opts.preview) {
    const clash = await db().bookingSlot.count({ where: { stationId: b.stationId, slotStart: { in: atomicSlotsFor(b.endAt, minutes) } } });
    return { preview: true as const, available: clash === 0, endAt: newEnd.toISOString(), extraAmount: extra.subtotal, total: addMoney(b.total.toFixed(2), extra.subtotal), balanceDue: addMoney(balanceDue(b), extra.subtotal) };
  }
  try {
    await db().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      await tx.bookingSlot.createMany({ data: atomicSlotsFor(b.endAt, minutes).map((slotStart) => ({ tenantId, stationId: b.stationId, bookingId, slotStart })) });
      const ext = [...(snapshot.extensions ?? []), { minutes, amount: extra.subtotal, at: now.toISOString() }];
      const moved = await tx.booking.updateMany({
        where: { id: bookingId, version: b.version, endAt: b.endAt },
        data: { endAt: newEnd, durationMinutes: b.durationMinutes + minutes, subtotal: addMoney(b.subtotal.toFixed(2), extra.subtotal), total: addMoney(b.total.toFixed(2), extra.subtotal), pricingSnapshot: { ...snapshot, extensions: ext } as Prisma.InputJsonValue, version: { increment: 1 } },
      });
      if (!moved.count) throw new AppError('CONFLICT', 'This booking was just updated. Please try again.');
      await tx.bookingStatusHistory.create({ data: { tenantId, bookingId, fromStatus: b.status, toStatus: b.status, actorType: actor.type, actorId: actor.id, reason: `Extended by ${minutes} minutes (${rupees(extra.subtotal)})`, metadata: { minutes, amount: extra.subtotal } } });
    });
  } catch (err) {
    if (isUnique(err)) throw new AppError('CONFLICT', 'The station is booked right after this session, so it cannot be extended that long.', [{ path: 'minutes', message: 'Overlaps another booking' }]);
    throw err;
  }
  await audit({ action: 'booking.extended', entityType: 'booking', entityId: bookingId, after: { minutes, amount: extra.subtotal, by: actor.type } });
  await emitBooking(bookingId);
  const fresh = await db().booking.findFirstOrThrow({ where: { id: bookingId } });
  return { preview: false as const, available: true, endAt: fresh.endAt.toISOString(), extraAmount: extra.subtotal, total: fresh.total.toFixed(2), balanceDue: balanceDue(fresh) };
}

async function loadBookableStationForExtension(stationId: string, from: Date, to: Date) {
  const s = await db().station.findFirst({ where: { id: stationId } });
  if (!s || !s.isActive || s.status !== 'ACTIVE') throw new AppError('CONFLICT', 'This station is not available for an extension');
  const maintenance = await db().stationMaintenance.findFirst({ where: { stationId, resolvedAt: null, startsAt: { lt: to }, OR: [{ endsAt: null }, { endsAt: { gt: from } }] } });
  if (maintenance) throw new AppError('CONFLICT', 'The station has maintenance scheduled after this session');
}

/** Staff: confirm a held booking without online payment (customer pays at the cafe). */
export async function confirmWithoutPayment(bookingId: string, actor: Actor, reason: string) {
  await db().$transaction(async (tx) => {
    const b = await tx.booking.findFirst({ where: { id: bookingId } });
    if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
    await applyTransition(tx, b, 'CONFIRM_WITHOUT_PAYMENT', actor, { reason, data: { confirmedAt: new Date(), holdExpiresAt: null } });
  });
  await afterConfirmed(bookingId);
  await audit({ action: 'booking.confirmed_by_staff', entityType: 'booking', entityId: bookingId, after: { reason } });
  await emitBooking(bookingId);
}

/** Staff: the customer did not come. Allowed once the grace period after the start has passed. */
export async function markNoShow(bookingId: string, actor: Actor, now = new Date()) {
  const grace = requireTenant().booking.graceMinutes;
  await db().$transaction(async (tx) => {
    const b = await tx.booking.findFirst({ where: { id: bookingId } });
    if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
    if (addMinutes(b.startAt, grace) > now) throw new AppError('CONFLICT', `Wait until ${grace} minutes after the start time`);
    await applyTransition(tx, b, 'MARK_NO_SHOW', actor, { data: { noShowAt: now }, reason: 'Customer did not arrive' });
  });
  await audit({ action: 'booking.no_show', entityType: 'booking', entityId: bookingId });
  await emitBooking(bookingId);
}

/** Reminder before the session (sent by the maintenance sweep; deduplicated per booking). */
export async function sendReminder(bookingId: string) {
  const b = await db().booking.findFirst({ where: { id: bookingId, status: 'CONFIRMED' } });
  if (!b?.userId) return;
  await notifyCustomer({ userId: b.userId, templateKey: 'booking_reminder', params: [b.bookingNumber, formatSlot(b.startAt)], title: `Reminder: ${b.bookingNumber}`, data: { bookingId } });
}

export { loadBookableStation };

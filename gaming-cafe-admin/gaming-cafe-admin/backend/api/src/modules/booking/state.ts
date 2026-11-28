import { transitionBooking, type BookingEvent } from '@gcs/shared';
import type { ActorType, BookingStatus } from '@gcs/types';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { notifyCustomer } from '../messaging/notify.js';

/**
 * Booking state helpers shared by the booking and payment engines:
 *  - every status change goes through `applyTransition` (state machine + actor check + optimistic lock +
 *    history row + slot release), never a bare `update({ status })`;
 *  - coupon usage, redeemed loyalty points and pre-ordered food stock are released when a booking ends
 *    without being used (expired/cancelled) and re-applied best-effort when a late payment recovers it.
 */

export type Tx = Parameters<Parameters<ReturnType<typeof tenantDb>['$transaction']>[0]>[0];
export interface Actor {
  type: ActorType;
  id: string | null;
}

interface BookingRow {
  id: string;
  status: BookingStatus;
  version: number;
}

export async function applyTransition(
  tx: Tx,
  booking: BookingRow,
  event: BookingEvent,
  actor: Actor,
  opts: { reason?: string; metadata?: Record<string, unknown>; data?: Record<string, unknown> } = {},
): Promise<BookingStatus> {
  const r = transitionBooking(booking.status, event, actor.type);
  if (!r.ok) {
    throw new AppError(r.reason === 'ACTOR_NOT_ALLOWED' ? 'FORBIDDEN' : 'CONFLICT', r.reason === 'ACTOR_NOT_ALLOWED' ? 'You cannot do that to this booking' : `This booking is ${booking.status.toLowerCase().replace('_', ' ')}`);
  }
  const updated = await tx.booking.updateMany({
    where: { id: booking.id, version: booking.version, status: booking.status },
    data: { status: r.to, version: { increment: 1 }, ...(opts.data ?? {}) },
  });
  if (!updated.count) throw new AppError('CONFLICT', 'This booking was just updated. Please refresh and try again.');
  await tx.bookingStatusHistory.create({
    data: {
      tenantId: requireTenantId(),
      bookingId: booking.id,
      fromStatus: booking.status,
      toStatus: r.to,
      actorType: actor.type,
      actorId: actor.id,
      reason: opts.reason?.slice(0, 500) ?? null,
      ...(opts.metadata ? { metadata: opts.metadata as never } : {}),
    },
  });
  if (r.releasesSlots) await tx.bookingSlot.deleteMany({ where: { bookingId: booking.id } });
  booking.status = r.to;
  booking.version += 1;
  return r.to;
}

/** Next document number from the tenant's sequence ("BK-000123"); the row lock serialises concurrent callers. */
export async function nextNumber(tx: Tx, key: string, fallbackPrefix: string): Promise<string> {
  const bumped = await tx.numberSequence.updateMany({ where: { key }, data: { current: { increment: 1 } } });
  if (!bumped.count) await tx.numberSequence.create({ data: { tenantId: requireTenantId(), key, prefix: fallbackPrefix, current: 1 } });
  const seq = await tx.numberSequence.findFirstOrThrow({ where: { key } });
  return `${seq.prefix}-${String(seq.current).padStart(6, '0')}`;
}

async function pointsLedger(tx: Tx, userId: string, delta: number, type: 'REDEEM' | 'REVERSAL' | 'EARN' | 'ADJUST', bookingId: string | null, reason: string, actorId: string | null = null): Promise<boolean> {
  if (delta === 0) return true;
  const applied = await tx.user.updateMany({ where: { id: userId, ...(delta < 0 ? { loyaltyPoints: { gte: -delta } } : {}) }, data: { loyaltyPoints: { increment: delta } } });
  if (!applied.count) return false;
  const u = await tx.user.findFirstOrThrow({ where: { id: userId }, select: { loyaltyPoints: true } });
  await tx.loyaltyTransaction.create({ data: { tenantId: requireTenantId(), userId, type, points: delta, balanceAfter: u.loyaltyPoints, bookingId, reason: reason.slice(0, 255), actorId } });
  return true;
}
export { pointsLedger };

/** Return coupon use, redeemed points and food stock for a booking that will not happen. Idempotent per booking. */
export async function releaseResources(tx: Tx, bookingId: string, why: string): Promise<void> {
  const b = await tx.booking.findFirstOrThrow({ where: { id: bookingId }, select: { userId: true, couponId: true, loyaltyPointsRedeemed: true, bookingNumber: true, userMembershipId: true, membershipMinutesUsed: true } });
  if (b.userMembershipId && b.membershipMinutesUsed > 0) {
    // Give the included hours back (once: the usage is cleared, the history keeps the record).
    await tx.userMembership.updateMany({ where: { id: b.userMembershipId }, data: { hoursRemaining: { increment: (b.membershipMinutesUsed / 60).toFixed(2) } } });
    await tx.booking.update({ where: { id: bookingId }, data: { membershipMinutesUsed: 0 } });
    await tx.bookingStatusHistory.create({ data: { tenantId: requireTenantId(), bookingId, fromStatus: null, toStatus: (await tx.booking.findFirstOrThrow({ where: { id: bookingId }, select: { status: true } })).status, actorType: 'SYSTEM', reason: `${b.membershipMinutesUsed} membership minutes returned (${why})` } });
  }
  if (b.couponId) {
    const red = await tx.couponRedemption.deleteMany({ where: { bookingId, couponId: b.couponId } });
    if (red.count) await tx.coupon.updateMany({ where: { id: b.couponId, usedCount: { gt: 0 } }, data: { usedCount: { decrement: 1 } } });
  }
  if (b.userId && b.loyaltyPointsRedeemed > 0) {
    const already = await tx.loyaltyTransaction.count({ where: { bookingId, type: 'REVERSAL', points: { gt: 0 }, reason: { startsWith: 'Returned' } } });
    const redeemed = await tx.loyaltyTransaction.count({ where: { bookingId, type: 'REDEEM' } });
    if (redeemed > already) await pointsLedger(tx, b.userId, b.loyaltyPointsRedeemed, 'REVERSAL', bookingId, `Returned: booking ${b.bookingNumber} ${why}`);
  }
  const orders = await tx.order.findMany({ where: { bookingId, status: { in: ['PENDING', 'CONFIRMED'] } }, include: { orderItems: { include: { menuItem: { select: { trackInventory: true } } } } } });
  for (const o of orders) {
    await tx.order.update({ where: { id: o.id }, data: { status: 'CANCELLED' } });
    for (const it of o.orderItems) {
      if (!it.menuItem.trackInventory) continue;
      await tx.menuItem.updateMany({ where: { id: it.menuItemId }, data: { stockQuantity: { increment: it.quantity } } });
      const after = await tx.menuItem.findFirstOrThrow({ where: { id: it.menuItemId }, select: { stockQuantity: true } });
      await tx.inventoryLog.create({ data: { tenantId: requireTenantId(), menuItemId: it.menuItemId, orderId: o.id, type: 'RETURN', quantityDelta: it.quantity, balanceAfter: after.stockQuantity, reason: `Order ${o.orderNumber} cancelled (${why})` } });
    }
  }
}

/**
 * Late payment recovered an EXPIRED booking: take back coupon use, points and food stock. Best effort —
 * the customer already paid the quoted price, so shortfalls (points spent elsewhere, stock sold) are logged
 * for staff instead of failing the confirmation.
 */
export async function reapplyResources(tx: Tx, bookingId: string): Promise<string[]> {
  const notes: string[] = [];
  const b = await tx.booking.findFirstOrThrow({ where: { id: bookingId }, select: { userId: true, couponId: true, couponDiscount: true, loyaltyPointsRedeemed: true, bookingNumber: true, pricingSnapshot: true } });
  const ms = (b.pricingSnapshot as { membership?: { id: string; minutesCovered: number } | null }).membership;
  if (ms && ms.minutesCovered > 0) {
    const hours = (ms.minutesCovered / 60).toFixed(2);
    const took = await tx.userMembership.updateMany({ where: { id: ms.id, hoursRemaining: { gte: hours } }, data: { hoursRemaining: { decrement: hours } } });
    if (took.count) await tx.booking.update({ where: { id: bookingId }, data: { userMembershipId: ms.id, membershipMinutesUsed: ms.minutesCovered } });
    else notes.push(`${ms.minutesCovered} membership minutes could not be re-applied (not enough hours left)`);
  }
  if (b.couponId && b.userId) {
    await tx.coupon.updateMany({ where: { id: b.couponId }, data: { usedCount: { increment: 1 } } });
    await tx.couponRedemption.create({ data: { tenantId: requireTenantId(), couponId: b.couponId, userId: b.userId, bookingId, amount: b.couponDiscount } });
  }
  if (b.userId && b.loyaltyPointsRedeemed > 0) {
    const ok = await pointsLedger(tx, b.userId, -b.loyaltyPointsRedeemed, 'REDEEM', bookingId, `Re-applied: booking ${b.bookingNumber} recovered after late payment`);
    if (!ok) notes.push(`${b.loyaltyPointsRedeemed} redeemed points could not be re-applied (balance too low)`);
  }
  const orders = await tx.order.findMany({ where: { bookingId, status: 'CANCELLED' }, include: { orderItems: { include: { menuItem: { select: { trackInventory: true, name: true } } } } } });
  for (const o of orders) {
    await tx.order.update({ where: { id: o.id }, data: { status: 'PENDING' } });
    for (const it of o.orderItems) {
      if (!it.menuItem.trackInventory) continue;
      const took = await tx.menuItem.updateMany({ where: { id: it.menuItemId, stockQuantity: { gte: it.quantity } }, data: { stockQuantity: { decrement: it.quantity } } });
      if (!took.count) {
        notes.push(`Not enough stock for ${it.quantity} × ${it.menuItem.name}`);
        continue;
      }
      const after = await tx.menuItem.findFirstOrThrow({ where: { id: it.menuItemId }, select: { stockQuantity: true } });
      await tx.inventoryLog.create({ data: { tenantId: requireTenantId(), menuItemId: it.menuItemId, orderId: o.id, type: 'SALE', quantityDelta: -it.quantity, balanceAfter: after.stockQuantity, reason: `Order ${o.orderNumber} restored (late payment)` } });
    }
  }
  return notes;
}

export function formatSlot(startAt: Date): string {
  const tz = requireTenant().timezone;
  const d = new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(startAt);
  const t = new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(startAt);
  return `${d}, ${t}`;
}
export const rupees = (v: string) => `₹${v.replace(/\.00$/, '')}`;

/**
 * Side effects after a booking becomes CONFIRMED (outside the transaction): WhatsApp + real-time event.
 * Food pre-orders stay PENDING until the session starts (Phase 6), so the kitchen only sees food for people
 * who are actually in the cafe.
 */
export async function afterConfirmed(bookingId: string): Promise<void> {
  const db = tenantDb();
  try {
    const b = await db.booking.findFirst({ where: { id: bookingId }, include: { station: { select: { name: true } } } });
    if (!b) return;
    if (b.userId) {
      await notifyCustomer({
        userId: b.userId,
        templateKey: 'booking_confirmed',
        params: [b.bookingNumber, b.station.name, formatSlot(b.startAt)],
        title: `Booking ${b.bookingNumber} confirmed`,
        data: { bookingId },
      });
    }
  } catch (err) {
    logger.error({ err: (err as Error).message, bookingId }, 'post-confirmation steps failed');
  }
}

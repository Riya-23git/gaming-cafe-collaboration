import { addMoney, cancelReturnsStock, compareMoney, subtractMoney, transitionOrder, type OrderEvent, type OrderStatusName } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { nextNumber, type Actor, type Tx } from '../booking/state.js';
import type { FoodLine } from '../booking/quote.js';
import { db, emitBooking, emitOrder } from './common.js';
import { notifyCustomer } from '../messaging/notify.js';

/**
 * Food orders. Every order is a ledger of items with stock taken through the inventory ledger (conditional
 * atomic decrement — no overselling). An order attached to a booking is part of that booking's bill: its total
 * is added to the booking total in the same transaction, and removed again if the order is cancelled.
 */

const BILL_OPEN = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'];

export interface NewOrder {
  branchId: string;
  bookingId?: string | null;
  sessionId?: string | null;
  userId?: string | null;
  source: 'POS' | 'IN_SESSION' | 'ONLINE';
  /** CONFIRMED = straight to the kitchen; PENDING = waits for the session to start. */
  status: 'PENDING' | 'CONFIRMED';
  food: FoodLine[];
  note?: string | null;
  createdById?: string | null;
  now?: Date;
}

export async function createOrder(tx: Tx, o: NewOrder) {
  if (!o.food.length) throw new AppError('VALIDATION_FAILED', 'Add at least one item');
  const tenantId = requireTenantId();
  const now = o.now ?? new Date();
  const subtotal = addMoney(...o.food.map((f) => f.lineTotal));
  const orderNumber = await nextNumber(tx, 'order', 'OD');
  const order = await tx.order.create({
    data: {
      tenantId,
      orderNumber,
      userId: o.userId ?? null,
      branchId: o.branchId,
      bookingId: o.bookingId ?? null,
      sessionId: o.sessionId ?? null,
      status: o.status,
      source: o.source,
      subtotal,
      total: subtotal,
      notes: o.note ?? null,
      createdById: o.createdById ?? null,
      confirmedAt: o.status === 'CONFIRMED' ? now : null,
    },
  });
  for (const f of o.food) {
    await tx.orderItem.create({ data: { tenantId, orderId: order.id, menuItemId: f.menuItemId, nameSnapshot: f.name, unitPrice: f.unitPrice, quantity: f.quantity, taxRatePercent: f.taxRatePercent, lineTotal: f.lineTotal } });
    const item = await tx.menuItem.findFirstOrThrow({ where: { id: f.menuItemId }, select: { trackInventory: true, name: true } });
    if (!item.trackInventory) continue;
    const took = await tx.menuItem.updateMany({ where: { id: f.menuItemId, stockQuantity: { gte: f.quantity } }, data: { stockQuantity: { decrement: f.quantity } } });
    if (!took.count) throw new AppError('CONFLICT', `${item.name} just sold out`, [{ path: 'food', message: f.menuItemId }]);
    const after = await tx.menuItem.findFirstOrThrow({ where: { id: f.menuItemId }, select: { stockQuantity: true } });
    await tx.inventoryLog.create({ data: { tenantId, menuItemId: f.menuItemId, orderId: order.id, type: 'SALE', quantityDelta: -f.quantity, balanceAfter: after.stockQuantity, reason: `Order ${orderNumber}`, actorId: o.createdById ?? null } });
  }
  if (o.bookingId) {
    const b = await tx.booking.findFirstOrThrow({ where: { id: o.bookingId } });
    if (!BILL_OPEN.includes(b.status)) throw new AppError('CONFLICT', 'Food can only be added to a confirmed or running booking');
    const moved = await tx.booking.updateMany({
      where: { id: b.id, version: b.version },
      data: { subtotal: addMoney(b.subtotal.toFixed(2), subtotal), total: addMoney(b.total.toFixed(2), subtotal), version: { increment: 1 } },
    });
    if (!moved.count) throw new AppError('CONFLICT', 'This bill was just updated. Please try again.');
  }
  return order;
}

const STAMP: Partial<Record<OrderStatusName, string>> = { CONFIRMED: 'confirmedAt', PREPARING: 'preparingAt', READY: 'readyAt', SERVED: 'servedAt', CANCELLED: 'cancelledAt' };

/** Kitchen/counter action on an order (state machine + optimistic lock). Cancelling returns stock if nothing was cooked. */
export async function orderAction(orderId: string, action: OrderEvent, actor: Actor, reason?: string, now = new Date()) {
  if (action === 'CANCEL' && !reason) throw new AppError('VALIDATION_FAILED', 'Add a reason for cancelling', [{ path: 'reason', message: 'Required' }]);
  const result = await db().$transaction(async (tx) => {
    const o = await tx.order.findFirst({ where: { id: orderId }, include: { orderItems: { include: { menuItem: { select: { trackInventory: true } } } } } });
    if (!o) throw new AppError('NOT_FOUND', 'Order not found');
    const to = transitionOrder(o.status as OrderStatusName, action);
    if (!to) throw new AppError('CONFLICT', `This order is already ${o.status.toLowerCase()}`);
    const stamp = STAMP[to];
    const moved = await tx.order.updateMany({
      where: { id: orderId, version: o.version, status: o.status },
      data: { status: to, version: { increment: 1 }, ...(stamp ? { [stamp]: now } : {}), ...(to === 'CANCELLED' ? { cancelReason: reason!.slice(0, 255) } : {}) },
    });
    if (!moved.count) throw new AppError('CONFLICT', 'This order was just updated by someone else');
    let creditDue = '0.00';
    if (to === 'CANCELLED') {
      if (cancelReturnsStock(o.status as OrderStatusName)) {
        for (const it of o.orderItems) {
          if (!it.menuItem.trackInventory) continue;
          await tx.menuItem.updateMany({ where: { id: it.menuItemId }, data: { stockQuantity: { increment: it.quantity } } });
          const after = await tx.menuItem.findFirstOrThrow({ where: { id: it.menuItemId }, select: { stockQuantity: true } });
          await tx.inventoryLog.create({ data: { tenantId: requireTenantId(), menuItemId: it.menuItemId, orderId, type: 'RETURN', quantityDelta: it.quantity, balanceAfter: after.stockQuantity, reason: `Order ${o.orderNumber} cancelled`, actorId: actor.id } });
        }
      }
      if (o.bookingId) {
        // Take the order off the booking's bill.
        const b = await tx.booking.findFirstOrThrow({ where: { id: o.bookingId } });
        if (!['CANCELLED', 'EXPIRED', 'NO_SHOW'].includes(b.status)) {
          const total = subtractMoney(b.total.toFixed(2), o.total.toFixed(2));
          await tx.booking.update({ where: { id: b.id }, data: { subtotal: subtractMoney(b.subtotal.toFixed(2), o.subtotal.toFixed(2)), total: compareMoney(total, '0.00') < 0 ? '0.00' : total, version: { increment: 1 } } });
          const paidNet = subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2));
          if (compareMoney(paidNet, total) > 0) creditDue = subtractMoney(paidNet, compareMoney(total, '0.00') < 0 ? '0.00' : total);
        }
      } else {
        const paid = o.amountPaid.toFixed(2);
        if (compareMoney(paid, '0.00') > 0) creditDue = paid;
      }
    }
    return { status: to, bookingId: o.bookingId, creditDue, orderNumber: o.orderNumber };
  });
  if (action === 'CANCEL') await audit({ action: 'order.cancelled', entityType: 'order', entityId: orderId, after: { reason, creditDue: result.creditDue } });
  if (result.status === 'READY') {
    // Tell the customer their food is ready (to the station during a session, otherwise at the counter).
    const o = await db().order.findFirst({ where: { id: orderId }, select: { userId: true, orderNumber: true, booking: { select: { status: true, station: { select: { name: true } } } } } });
    if (o?.userId) await notifyCustomer({ userId: o.userId, templateKey: 'order_ready', params: [o.orderNumber, o.booking?.status === 'IN_PROGRESS' ? ` and on its way to ${o.booking.station.name}` : ' at the counter'], title: 'Your order is ready', data: { orderId } });
  }
  await emitOrder(orderId);
  if (result.bookingId && action === 'CANCEL') await emitBooking(result.bookingId);
  return result;
}

/** Sends a booking's waiting pre-orders to the kitchen (called when the session starts). */
export async function fireBookingOrders(tx: Tx, bookingId: string, now: Date): Promise<string[]> {
  const pending = await tx.order.findMany({ where: { bookingId, status: 'PENDING' }, select: { id: true } });
  if (pending.length) await tx.order.updateMany({ where: { bookingId, status: 'PENDING' }, data: { status: 'CONFIRMED', confirmedAt: now, version: { increment: 1 } } });
  return pending.map((p) => p.id);
}

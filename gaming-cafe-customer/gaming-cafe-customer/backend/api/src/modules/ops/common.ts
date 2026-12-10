import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { currentStaff } from '../auth/middleware.js';
import type { Actor } from '../booking/state.js';
import { emit } from '../../realtime/bus.js';

/**
 * Helpers shared by the counter-operations modules (floor, sessions, POS, kitchen, invoices, shifts).
 */

export const db = () => tenantDb();

export function staffActor(): Actor {
  return { type: 'STAFF', id: currentStaff().staffId };
}

/** Branch ids this staff member may operate in (all branches unless restricted). */
export async function accessibleBranchIds(): Promise<string[]> {
  const me = currentStaff();
  const staff = await db().staff.findFirstOrThrow({ where: { id: me.staffId }, select: { allBranches: true, staffBranches: { select: { branchId: true } } } });
  if (staff.allBranches || me.role === 'OWNER') return (await db().branch.findMany({ where: { isActive: true }, select: { id: true } })).map((b) => b.id);
  return staff.staffBranches.map((b) => b.branchId);
}

/** Throws unless the signed-in staff member works at this branch. Returns the branch id. */
export async function assertBranchAccess(branchId: string): Promise<string> {
  const ids = await accessibleBranchIds();
  if (!ids.includes(branchId)) throw new AppError('NOT_FOUND', 'Branch not found');
  return branchId;
}

/** Picks the requested branch (checked) or the staff member's first branch. */
export async function resolveBranch(branchId?: string | null): Promise<string> {
  if (branchId) return assertBranchAccess(branchId);
  const ids = await accessibleBranchIds();
  if (!ids.length) throw new AppError('NOT_FOUND', 'No branch is assigned to you');
  const first = await db().branch.findFirst({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  return first!.id;
}

/* ------------------------------------------------------------ real-time ---------------------------------------------- */
// Events carry ids and statuses only; screens refetch through the normal authenticated API. Always called
// after the database transaction has committed, so a client that refetches sees the new state.

export async function emitBooking(bookingId: string): Promise<void> {
  try {
    const b = await db().booking.findFirst({ where: { id: bookingId }, select: { branchId: true, stationId: true, status: true, userId: true } });
    if (!b) return;
    emit({ type: 'booking', branchId: b.branchId, bookingId, status: b.status, userId: b.userId });
    emit({ type: 'floor', branchId: b.branchId, stationId: b.stationId });
  } catch (err) {
    logger.warn({ bookingId, err: (err as Error).message }, 'could not publish booking event');
  }
}

export async function emitSession(sessionId: string): Promise<void> {
  try {
    const s = await db().gameSession.findFirst({ where: { id: sessionId }, select: { branchId: true, stationId: true, bookingId: true, status: true, userId: true } });
    if (!s) return;
    emit({ type: 'session', branchId: s.branchId, sessionId, bookingId: s.bookingId, status: s.status, userId: s.userId });
    emit({ type: 'floor', branchId: s.branchId, stationId: s.stationId });
  } catch (err) {
    logger.warn({ sessionId, err: (err as Error).message }, 'could not publish session event');
  }
}

/** Announces an order change. Pass `created` when the order was just placed: the event then carries what to show. */
export async function emitOrder(orderId: string, created?: { byCustomer: boolean }): Promise<void> {
  try {
    const o = await db().order.findFirst({
      where: { id: orderId },
      select: { branchId: true, status: true, bookingId: true, orderNumber: true, total: true, source: true, booking: { select: { bookingNumber: true, customerName: true, station: { select: { name: true } } } } },
    });
    if (o) {
      emit({
        type: 'order',
        branchId: o.branchId,
        orderId,
        status: o.status,
        bookingId: o.bookingId,
        ...(created
          ? { created: { orderNumber: o.orderNumber, total: o.total.toFixed(2), source: o.source, byCustomer: created.byCustomer, bookingNumber: o.booking?.bookingNumber ?? null, customer: o.booking?.customerName ?? null, station: o.booking?.station.name ?? null } }
          : {}),
      });
    }
  } catch (err) {
    logger.warn({ orderId, err: (err as Error).message }, 'could not publish order event');
  }
}

export async function emitPayment(paymentId: string): Promise<void> {
  try {
    const p = await db().payment.findFirst({ where: { id: paymentId }, select: { status: true, bookingId: true, orderId: true, userId: true, booking: { select: { branchId: true } }, order: { select: { branchId: true } } } });
    if (p) emit({ type: 'payment', branchId: p.booking?.branchId ?? p.order?.branchId ?? null, paymentId, status: p.status, bookingId: p.bookingId, orderId: p.orderId, userId: p.userId });
  } catch (err) {
    logger.warn({ paymentId, err: (err as Error).message }, 'could not publish payment event');
  }
}

export function emitFloor(branchId: string, stationId?: string): void {
  emit({ type: 'floor', branchId, ...(stationId ? { stationId } : {}) });
}

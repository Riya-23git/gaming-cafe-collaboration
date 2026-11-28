import { Router } from 'express';
import { logger } from '../../lib/logger.js';
import { onPaymentCaptured } from '../payments/engine.js';
import { db, emitBooking, emitOrder, emitPayment } from './common.js';
import { floorRouter } from './floor-routes.js';
import { maybeAutoInvoice } from './invoices.js';
import { posRouter } from './pos-routes.js';
import { registerGrowthHooks } from '../growth/index.js';

/** Counter operations (Phase 6): floor, sessions, POS, kitchen, invoices, shifts, reports, calendar. */
export const opsRouter: Router = Router();
opsRouter.use(floorRouter, posRouter);

let registered = false;

/**
 * After any captured payment (online, webhook, payment link or counter): push live updates and, when the bill is
 * settled and finished, issue the tax invoice. Registered once per process (API and worker).
 */
export function registerOperationsHooks(): void {
  if (registered) return;
  registered = true;
  registerGrowthHooks();
  onPaymentCaptured(async (paymentId) => {
    await emitPayment(paymentId);
    const p = await db().payment.findFirst({ where: { id: paymentId }, select: { bookingId: true, orderId: true } });
    if (!p) return;
    if (p.bookingId) await emitBooking(p.bookingId);
    if (p.orderId) await emitOrder(p.orderId);
    const target = p.bookingId ? { bookingId: p.bookingId } : p.orderId ? { orderId: p.orderId } : null;
    if (!target) return;
    try {
      await maybeAutoInvoice(target, { type: 'SYSTEM', id: null });
    } catch (err) {
      logger.warn({ paymentId, err: (err as Error).message }, 'automatic invoice failed; staff can issue it from the bill');
    }
  });
}

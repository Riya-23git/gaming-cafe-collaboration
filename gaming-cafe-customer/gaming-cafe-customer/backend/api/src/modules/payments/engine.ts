import { addMinutes, addMoney, atomicSlotsFor, canTransitionPayment, compareMoney, fromPaise, latePaymentAction, loyaltyEarned, subtractMoney, toPaise } from '@gcs/shared';
import type { PaymentStatus } from '@gcs/types';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { afterConfirmed, applyTransition, pointsLedger, reapplyResources, rupees, type Actor, type Tx } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { razorpay, RazorpayError, requireRazorpay, verifyCheckoutSignature, type RzPayment } from './razorpay.js';

/**
 * Payment engine. Rules (docs/architecture.md §5):
 *  - amounts are always computed here from the booking in the DB, never taken from the client;
 *  - a booking is confirmed only from verified provider data: checkout signature + server-side fetch, or a
 *    signed webhook — both funnel into `applyCapture`, which is idempotent;
 *  - every money movement is a ledger row (payments, payment_attempts, wallet_transactions, refunds).
 */

const PAID_STATUSES: PaymentStatus[] = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'];
const db = () => tenantDb();
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Hooks run after a payment is captured (outside the transaction): counter operations use this to push live
 * updates and issue the tax invoice once a bill is settled. A failing hook never undoes the capture.
 */
type CaptureHook = (paymentId: string) => Promise<void>;
const captureHooks: CaptureHook[] = [];
export function onPaymentCaptured(hook: CaptureHook): void {
  if (!captureHooks.includes(hook)) captureHooks.push(hook);
}
export async function runCaptureHooks(paymentId: string): Promise<void> {
  for (const h of captureHooks) {
    try {
      await h(paymentId);
    } catch (err) {
      logger.error({ paymentId, err: (err as Error).message }, 'post-capture step failed');
    }
  }
}

/**
 * Purpose handlers (memberships, tournament entries): run INSIDE the capture transaction, so the thing that was
 * paid for is granted atomically with the payment. Return a short label for the receipt message, or `null` when
 * the purchase can no longer be granted (the payment is then refunded automatically).
 */
type PurposeHandler = (tx: Tx, payment: { id: string; userId: string | null; amount: string; metadata: Record<string, string> }) => Promise<{ label: string } | null>;
const purposeHandlers = new Map<string, PurposeHandler>();
export function onPurposeCaptured(purpose: 'MEMBERSHIP' | 'TOURNAMENT', handler: PurposeHandler): void {
  purposeHandlers.set(purpose, handler);
}

/** What is still owed on a booking: total − (paid − refunded). Nothing is owed on a booking that did not happen. */
export function balanceDue(b: { status?: string; total: { toFixed(n: number): string }; amountPaid: { toFixed(n: number): string }; amountRefunded: { toFixed(n: number): string } }): string {
  if (b.status === 'CANCELLED' || b.status === 'EXPIRED' || b.status === 'NO_SHOW') return '0.00';
  const due = subtractMoney(b.total.toFixed(2), subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2)));
  return compareMoney(due, '0.00') > 0 ? due : '0.00';
}

export interface OnlineCheckout {
  method: 'ONLINE';
  paymentId: string;
  keyId: string;
  orderId: string;
  amount: number;
  currency: 'INR';
  name: string;
  description: string;
  prefill: { contact: string; name?: string };
}
export type StartPaymentResult = OnlineCheckout | { method: 'WALLET'; paymentId: string; status: string };

async function nextAttemptNo(tx: Pick<Tx, 'paymentAttempt'>, paymentId: string) {
  return (await tx.paymentAttempt.count({ where: { paymentId } })) + 1;
}

/** Customer starts paying for a booking (advance, full amount, or a remaining balance). */
export async function startBookingPayment(bookingId: string, userId: string, input: { method: 'ONLINE' | 'WALLET'; payFull: boolean }, now = new Date()): Promise<StartPaymentResult> {
  const b = await db().booking.findFirst({ where: { id: bookingId, userId }, include: { station: { select: { name: true } }, user: { select: { phone: true, name: true } } } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  const holding = b.status === 'HELD' || b.status === 'PENDING_PAYMENT';
  const active = b.status === 'CONFIRMED' || b.status === 'CHECKED_IN' || b.status === 'IN_PROGRESS';
  if (!holding && !active) throw new AppError('CONFLICT', `This booking is ${b.status.toLowerCase().replace('_', ' ')}`);
  if (holding && b.holdExpiresAt && b.holdExpiresAt <= now) throw new AppError('CONFLICT', 'Your hold on this slot has expired. Please book again.', [{ path: 'holdExpiresAt', message: 'expired' }]);
  const due = balanceDue(b);
  const paidNet = subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2));
  const advanceLeft = subtractMoney(b.advanceRequired.toFixed(2), paidNet);
  const amount = holding && !input.payFull && compareMoney(advanceLeft, '0.00') > 0 ? advanceLeft : due;
  if (compareMoney(amount, '0.00') <= 0) throw new AppError('CONFLICT', 'Nothing is due on this booking');
  const actor: Actor = { type: 'CUSTOMER', id: userId };

  if (input.method === 'WALLET') {
    const payment = await db().$transaction(async (tx) => {
      const debited = await tx.user.updateMany({ where: { id: userId, walletBalance: { gte: amount } }, data: { walletBalance: { decrement: amount } } });
      if (!debited.count) throw new AppError('CONFLICT', 'Your wallet balance is too low for this payment');
      const p = await tx.payment.create({ data: { tenantId: requireTenantId(), purpose: 'BOOKING', method: 'WALLET', provider: 'WALLET', status: 'CREATED', bookingId, userId, amount } });
      const u = await tx.user.findFirstOrThrow({ where: { id: userId }, select: { walletBalance: true } });
      await tx.walletTransaction.create({ data: { tenantId: requireTenantId(), userId, type: 'DEBIT', amount: `-${amount}`, balanceAfter: u.walletBalance, paymentId: p.id, bookingId, reason: `Booking ${b.bookingNumber}`, idempotencyKey: `pay-${p.id}` } });
      return p;
    });
    const r = await applyCapture(payment.id, { providerPaymentId: null, amountPaise: Number(toPaise(amount)), method: 'wallet' }, { type: 'SYSTEM', id: null });
    return { method: 'WALLET', paymentId: payment.id, status: r.bookingStatus ?? b.status };
  }

  const creds = await requireRazorpay();
  // Retry: reuse an open order for the same amount (Razorpay allows several attempts per order).
  const open = await db().payment.findFirst({ where: { bookingId, provider: 'RAZORPAY', status: { in: ['CREATED', 'PENDING', 'FAILED'] }, amount, providerOrderId: { not: null } }, orderBy: { createdAt: 'desc' } });
  let paymentId: string;
  let orderId: string;
  if (open?.providerOrderId) {
    paymentId = open.id;
    orderId = open.providerOrderId;
  } else {
    const p = await db().payment.create({ data: { tenantId: requireTenantId(), purpose: 'BOOKING', method: 'ONLINE', provider: 'RAZORPAY', status: 'CREATED', bookingId, userId, amount } });
    let order;
    try {
      order = await razorpay.createOrder(creds, Number(toPaise(amount)), p.id, { paymentId: p.id, bookingId, bookingNumber: b.bookingNumber, tenant: requireTenant().slug });
    } catch (err) {
      await db().payment.update({ where: { id: p.id }, data: { status: 'FAILED', failedAt: new Date(), failureReason: err instanceof RazorpayError ? err.message.slice(0, 255) : 'order creation failed' } });
      await db().paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId: p.id, attemptNo: 1, status: 'FAILED', errorCode: err instanceof RazorpayError ? err.code : 'ERROR', errorDescription: (err as Error).message.slice(0, 500) } });
      throw new AppError('SERVICE_UNAVAILABLE', 'Online payment could not be started. Please try again.');
    }
    await db().payment.update({ where: { id: p.id }, data: { providerOrderId: order.id } });
    paymentId = p.id;
    orderId = order.id;
  }
  await db().$transaction(async (tx) => {
    await tx.paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId, attemptNo: await nextAttemptNo(tx, paymentId), status: 'CREATED', providerOrderId: orderId } });
    if (b.status === 'HELD') {
      // Give the customer at least 5 minutes to finish checkout once the payment window opens.
      const hold = b.holdExpiresAt && b.holdExpiresAt > addMinutes(now, 5) ? b.holdExpiresAt : addMinutes(now, 5);
      await applyTransition(tx, b, 'PAY_INITIATED', actor, { data: { holdExpiresAt: hold }, metadata: { paymentId } });
    }
  });
  return {
    method: 'ONLINE',
    paymentId,
    keyId: creds.keyId,
    orderId,
    amount: Number(toPaise(amount)),
    currency: 'INR',
    name: requireTenant().name,
    description: `${b.station.name}, booking ${b.bookingNumber}`,
    prefill: { contact: b.user?.phone ?? '', ...(b.user?.name ? { name: b.user.name } : {}) },
  };
}

/** Wallet top-up through Razorpay; credited when the payment is captured. */
export async function startWalletTopup(userId: string, amount: string): Promise<OnlineCheckout> {
  return startOnlinePayment({ userId, purpose: 'WALLET_TOPUP', amount, description: 'Wallet top-up' });
}

/**
 * Starts a Razorpay order for a non-booking purpose (wallet top-up, membership, tournament entry). The amount is
 * decided by the caller from server-side data; `metadata` tells the purpose handler what to do on capture.
 */
export async function startOnlinePayment(input: { userId: string; purpose: 'WALLET_TOPUP' | 'MEMBERSHIP' | 'TOURNAMENT'; amount: string; description: string; metadata?: Record<string, string> }): Promise<OnlineCheckout> {
  const creds = await requireRazorpay();
  const user = await db().user.findFirstOrThrow({ where: { id: input.userId }, select: { phone: true, name: true } });
  const p = await db().payment.create({ data: { tenantId: requireTenantId(), purpose: input.purpose, method: 'ONLINE', provider: 'RAZORPAY', status: 'CREATED', userId: input.userId, amount: input.amount, ...(input.metadata ? { metadata: input.metadata } : {}) } });
  let order;
  try {
    order = await razorpay.createOrder(creds, Number(toPaise(input.amount)), p.id, { paymentId: p.id, purpose: input.purpose.toLowerCase(), tenant: requireTenant().slug });
  } catch {
    await db().payment.update({ where: { id: p.id }, data: { status: 'FAILED', failedAt: new Date(), failureReason: 'order creation failed' } });
    throw new AppError('SERVICE_UNAVAILABLE', 'Online payment could not be started. Please try again.');
  }
  await db().payment.update({ where: { id: p.id }, data: { providerOrderId: order.id } });
  await db().paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId: p.id, attemptNo: 1, status: 'CREATED', providerOrderId: order.id } });
  return { method: 'ONLINE', paymentId: p.id, keyId: creds.keyId, orderId: order.id, amount: Number(toPaise(input.amount)), currency: 'INR', name: requireTenant().name, description: input.description, prefill: { contact: user.phone, ...(user.name ? { name: user.name } : {}) } };
}

/**
 * Pays a non-booking purpose from the customer's wallet: conditional debit + CAPTURED payment in one transaction,
 * then the same purpose handler as an online capture.
 */
export async function payFromWallet(input: { userId: string; purpose: 'MEMBERSHIP' | 'TOURNAMENT'; amount: string; reason: string; metadata: Record<string, string> }): Promise<string> {
  const paymentId = await db().$transaction(async (tx) => {
    const debited = await tx.user.updateMany({ where: { id: input.userId, walletBalance: { gte: input.amount } }, data: { walletBalance: { decrement: input.amount } } });
    if (!debited.count) throw new AppError('VALIDATION_FAILED', 'Not enough balance in your wallet', [{ path: 'method', message: 'Wallet too low' }]);
    const p = await tx.payment.create({ data: { tenantId: requireTenantId(), purpose: input.purpose, method: 'WALLET', provider: 'WALLET', status: 'CREATED', userId: input.userId, amount: input.amount, metadata: input.metadata } });
    const u = await tx.user.findFirstOrThrow({ where: { id: input.userId }, select: { walletBalance: true } });
    await tx.walletTransaction.create({ data: { tenantId: requireTenantId(), userId: input.userId, type: 'DEBIT', amount: `-${input.amount}`, balanceAfter: u.walletBalance, paymentId: p.id, reason: input.reason.slice(0, 255), idempotencyKey: `pay-${p.id}` } });
    return p.id;
  });
  await applyCapture(paymentId, { providerPaymentId: null, amountPaise: Number(toPaise(input.amount)), method: 'wallet' }, { type: 'CUSTOMER', id: input.userId });
  return paymentId;
}

/**
 * Browser callback after Razorpay Checkout. The signature proves the ids came from Razorpay, and the payment
 * is then fetched server-side: status and amount come from Razorpay, never from the browser.
 */
export async function verifyCheckout(userId: string, input: { orderId: string; paymentId: string; signature: string }) {
  const payment = await db().payment.findFirst({ where: { providerOrderId: input.orderId, userId } });
  if (!payment) throw new AppError('NOT_FOUND', 'Payment not found');
  const creds = await requireRazorpay();
  if (!verifyCheckoutSignature(input.orderId, input.paymentId, input.signature, creds.keySecret)) {
    await db().paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId: payment.id, attemptNo: await nextAttemptNo(db(), payment.id), status: 'FAILED', providerOrderId: input.orderId, providerPaymentId: input.paymentId, errorCode: 'BAD_SIGNATURE', errorDescription: 'Checkout signature did not match' } });
    throw new AppError('VALIDATION_FAILED', 'Payment could not be verified');
  }
  const rz = await razorpay.fetchPayment(creds, input.paymentId);
  return syncProviderPayment(payment.id, rz, { type: 'SYSTEM', id: null });
}

/** Applies a Razorpay payment entity (from fetch or webhook) to our payment row. */
export async function syncProviderPayment(paymentId: string, rz: RzPayment, actor: Actor): Promise<{ paymentStatus: PaymentStatus; bookingStatus: string | null }> {
  const p = await db().payment.findFirstOrThrow({ where: { id: paymentId } });
  if (rz.order_id !== p.providerOrderId) throw new AppError('VALIDATION_FAILED', 'Payment does not belong to this order');
  if (rz.status === 'authorized') {
    // Orders are created with auto-capture; capture explicitly if the account has it disabled.
    try {
      rz = await razorpay.capture(await requireRazorpay(), rz.id, rz.amount);
    } catch (err) {
      logger.warn({ paymentId, err: (err as Error).message }, 'capture of authorized payment failed');
    }
  }
  if (rz.status === 'captured' || rz.status === 'refunded') {
    return applyCapture(paymentId, { providerPaymentId: rz.id, amountPaise: rz.amount, method: rz.method ?? 'online' }, actor);
  }
  if (rz.status === 'failed') {
    await markFailed(paymentId, rz);
    return { paymentStatus: 'FAILED', bookingStatus: null };
  }
  return { paymentStatus: p.status, bookingStatus: null };
}

export async function markFailed(paymentId: string, rz: RzPayment) {
  await db().$transaction(async (tx) => {
    const p = await tx.payment.findFirstOrThrow({ where: { id: paymentId } });
    await tx.paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId, attemptNo: await nextAttemptNo(tx, paymentId), status: 'FAILED', providerOrderId: p.providerOrderId, providerPaymentId: rz.id, errorCode: rz.error_code ?? null, errorDescription: rz.error_description?.slice(0, 500) ?? null, raw: { status: rz.status, method: rz.method ?? null } } });
    // Out-of-order webhooks (failed after captured) must not downgrade a payment.
    if (canTransitionPayment(p.status, 'FAILED')) await tx.payment.updateMany({ where: { id: paymentId, status: p.status }, data: { status: 'FAILED', failedAt: new Date(), failureReason: rz.error_description?.slice(0, 255) ?? 'Payment failed' } });
  });
}

/**
 * Idempotent "payment captured" routine — every path that learns about a captured payment ends here.
 * Handles booking confirmation, balance payments, late payment after hold expiry (re-acquire slots or
 * auto-refund), cancelled bookings (auto-refund) and wallet top-ups.
 */
export async function applyCapture(paymentId: string, cap: { providerPaymentId: string | null; amountPaise: number; method: string }, actor: Actor): Promise<{ paymentStatus: PaymentStatus; bookingStatus: string | null; duplicate?: boolean }> {
  const outcome = await db().$transaction(async (tx) => {
    const p = await tx.payment.findFirstOrThrow({ where: { id: paymentId } });
    if (PAID_STATUSES.includes(p.status)) return { kind: 'duplicate' as const, p };
    if (BigInt(cap.amountPaise) !== toPaise(p.amount.toFixed(2))) {
      await tx.paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId, attemptNo: await nextAttemptNo(tx, paymentId), status: 'FAILED', providerOrderId: p.providerOrderId, providerPaymentId: cap.providerPaymentId, errorCode: 'AMOUNT_MISMATCH', errorDescription: `Expected ${p.amount.toFixed(2)}, got ${fromPaise(BigInt(cap.amountPaise))}` } });
      throw new AppError('CONFLICT', 'Payment amount does not match');
    }
    const moved = await tx.payment.updateMany({ where: { id: paymentId, status: p.status }, data: { status: 'CAPTURED', capturedAt: new Date(), providerPaymentId: cap.providerPaymentId, metadata: { method: cap.method } } });
    if (!moved.count) return { kind: 'duplicate' as const, p };
    await tx.paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId, attemptNo: await nextAttemptNo(tx, paymentId), status: 'CAPTURED', providerOrderId: p.providerOrderId, providerPaymentId: cap.providerPaymentId } });
    const amount = p.amount.toFixed(2);

    if (p.purpose === 'WALLET_TOPUP' && p.userId) {
      await tx.user.updateMany({ where: { id: p.userId }, data: { walletBalance: { increment: amount } } });
      const u = await tx.user.findFirstOrThrow({ where: { id: p.userId }, select: { walletBalance: true } });
      await tx.walletTransaction.create({ data: { tenantId: requireTenantId(), userId: p.userId, type: 'TOPUP', amount, balanceAfter: u.walletBalance, paymentId, reason: 'Wallet top-up', idempotencyKey: `topup-${paymentId}` } });
      return { kind: 'topup' as const, p };
    }
    if (!p.bookingId && p.orderId) {
      // Counter food sale paid online (payment link).
      await tx.order.update({ where: { id: p.orderId }, data: { amountPaid: { increment: amount } } });
      return { kind: 'order' as const, p };
    }
    const handler = purposeHandlers.get(p.purpose);
    if (handler) {
      const granted = await handler(tx, { id: p.id, userId: p.userId, amount, metadata: (p.metadata ?? {}) as Record<string, string> });
      return granted ? { kind: 'purpose' as const, p, label: granted.label } : { kind: 'purpose-refund' as const, p };
    }
    if (!p.bookingId) return { kind: 'other' as const, p };

    const b = await tx.booking.findFirstOrThrow({ where: { id: p.bookingId } });
    await tx.booking.update({ where: { id: b.id }, data: { amountPaid: { increment: amount } } });
    const action = latePaymentAction(b.status);
    if (action === 'CONFIRM') {
      await applyTransition(tx, b, 'PAYMENT_CAPTURED', actor, { data: { confirmedAt: new Date(), holdExpiresAt: null }, metadata: { paymentId } });
      return { kind: 'confirmed' as const, p, bookingId: b.id };
    }
    if (action === 'ALREADY_CONFIRMED') return { kind: 'balance' as const, p, bookingId: b.id };
    if (action === 'REFUND') return { kind: 'refund' as const, p, bookingId: b.id, reason: `Booking ${b.bookingNumber} was ${b.status.toLowerCase()} when the payment arrived` };
    return { kind: 'late' as const, p, bookingId: b.id };
  });

  if (outcome.kind === 'duplicate') return { paymentStatus: outcome.p.status, bookingStatus: null, duplicate: true };
  await runCaptureHooks(paymentId);
  if (outcome.kind === 'order') return { paymentStatus: 'CAPTURED', bookingStatus: null };
  if (outcome.kind === 'purpose') {
    if (outcome.p.userId) await notifyCustomer({ userId: outcome.p.userId, templateKey: 'payment_received', params: [rupees(outcome.p.amount.toFixed(2)), outcome.label], title: 'Payment received', data: { paymentId } });
    return { paymentStatus: 'CAPTURED', bookingStatus: null };
  }
  if (outcome.kind === 'purpose-refund') {
    await refundPayment(paymentId, outcome.p.amount.toFixed(2), 'Could not be completed when the payment arrived (e.g. no slots left)', 'ORIGINAL', { type: 'SYSTEM', id: null }, `auto-${paymentId}`);
    return { paymentStatus: 'REFUNDED', bookingStatus: null };
  }
  if (outcome.kind === 'topup' || outcome.kind === 'other') {
    if (outcome.p.userId) await notifyCustomer({ userId: outcome.p.userId, templateKey: 'payment_received', params: [rupees(outcome.p.amount.toFixed(2)), 'wallet top-up'], title: 'Wallet topped up', data: { paymentId } });
    return { paymentStatus: 'CAPTURED', bookingStatus: null };
  }

  const bookingId = outcome.bookingId;
  if (outcome.kind === 'late') {
    const recovered = await recoverLatePayment(bookingId, paymentId, actor);
    if (!recovered) return { paymentStatus: 'REFUNDED', bookingStatus: 'EXPIRED' };
  }
  if (outcome.kind === 'refund') {
    await refundPayment(paymentId, outcome.p.amount.toFixed(2), outcome.reason, 'ORIGINAL', { type: 'SYSTEM', id: null }, `auto-${paymentId}`);
    return { paymentStatus: 'REFUNDED', bookingStatus: null };
  }
  await earnLoyalty(bookingId, paymentId, outcome.p.amount.toFixed(2));
  if (outcome.kind === 'confirmed' || outcome.kind === 'late') await afterConfirmed(bookingId);
  if (outcome.p.userId && outcome.kind === 'balance') {
    const b = await db().booking.findFirstOrThrow({ where: { id: bookingId }, select: { bookingNumber: true } });
    await notifyCustomer({ userId: outcome.p.userId, templateKey: 'payment_received', params: [rupees(outcome.p.amount.toFixed(2)), `booking ${b.bookingNumber}`], title: 'Payment received', data: { bookingId, paymentId } });
  }
  const b = await db().booking.findFirstOrThrow({ where: { id: bookingId }, select: { status: true } });
  return { paymentStatus: 'CAPTURED', bookingStatus: b.status };
}

/** Late payment success: try to take the same slots back atomically; otherwise refund in full (mandatory #6). */
async function recoverLatePayment(bookingId: string, paymentId: string, actor: Actor): Promise<boolean> {
  try {
    const notes = await db().$transaction(async (tx) => {
      const b = await tx.booking.findFirstOrThrow({ where: { id: bookingId } });
      if (b.status !== 'EXPIRED') return [];
      await tx.bookingSlot.createMany({ data: atomicSlotsFor(b.startAt, b.durationMinutes).map((slotStart) => ({ tenantId: requireTenantId(), stationId: b.stationId, bookingId, slotStart })) });
      await applyTransition(tx, b, 'LATE_PAYMENT_RECOVERED', actor, { data: { confirmedAt: new Date(), holdExpiresAt: null }, reason: 'Payment arrived after the hold expired; slots were still free', metadata: { paymentId } });
      return reapplyResources(tx, bookingId);
    });
    if (notes.length) await db().booking.update({ where: { id: bookingId }, data: { notes: `Recovered after late payment. ${notes.join('. ')}` } });
    await audit({ action: 'booking.late_payment_recovered', entityType: 'booking', entityId: bookingId, after: { paymentId, notes } });
    return true;
  } catch (err) {
    if (!isUnique(err)) throw err;
    const p = await db().payment.findFirstOrThrow({ where: { id: paymentId } });
    const b = await db().booking.findFirstOrThrow({ where: { id: bookingId }, select: { bookingNumber: true, userId: true } });
    await refundPayment(paymentId, p.amount.toFixed(2), `Late payment for ${b.bookingNumber}: the slot was booked by someone else`, 'ORIGINAL', { type: 'SYSTEM', id: null }, `late-${paymentId}`);
    if (b.userId) await notifyCustomer({ userId: b.userId, templateKey: 'booking_payment_late', params: [rupees(p.amount.toFixed(2)), b.bookingNumber], title: 'Payment refunded', data: { bookingId, paymentId } });
    await audit({ action: 'booking.late_payment_refunded', entityType: 'booking', entityId: bookingId, after: { paymentId } });
    return false;
  }
}

export async function earnLoyalty(bookingId: string, paymentId: string, amount: string) {
  const per100 = requireTenant().loyalty.pointsPer100;
  const points = loyaltyEarned(amount, per100);
  if (!points) return;
  const b = await db().booking.findFirst({ where: { id: bookingId }, select: { userId: true, bookingNumber: true } });
  if (!b?.userId) return;
  await db().$transaction(async (tx) => {
    // One EARN row per payment, even if capture is processed twice.
    if (await tx.loyaltyTransaction.count({ where: { bookingId, type: 'EARN', reason: { contains: paymentId } } })) return;
    await pointsLedger(tx, b.userId!, points, 'EARN', bookingId, `Earned on ${b.bookingNumber} (payment ${paymentId})`);
  });
}

/**
 * Refund (full or partial) of one captured payment, to the original method or to the customer's wallet.
 * Amounts are reserved on the payment/booking first (so concurrent refunds can never exceed what was paid),
 * then the provider is called; a provider failure releases the reservation and marks the refund FAILED.
 */
export async function refundPayment(paymentId: string, amount: string, reason: string, to: 'ORIGINAL' | 'WALLET', actor: Actor, idempotencyKey: string): Promise<{ refundId: string; status: string; duplicate?: boolean }> {
  if (compareMoney(amount, '0.00') <= 0) throw new AppError('VALIDATION_FAILED', 'Refund amount must be more than 0');
  const existing = await db().refund.findFirst({ where: { idempotencyKey } });
  if (existing) return { refundId: existing.id, status: existing.status, duplicate: true };

  const reserved = await db().$transaction(async (tx) => {
    const p = await tx.payment.findFirstOrThrow({ where: { id: paymentId } });
    if (!PAID_STATUSES.includes(p.status) || p.status === 'REFUNDED') throw new AppError('CONFLICT', 'This payment cannot be refunded');
    const refundable = subtractMoney(p.amount.toFixed(2), p.amountRefunded.toFixed(2));
    if (compareMoney(amount, refundable) > 0) throw new AppError('VALIDATION_FAILED', `At most ${rupees(refundable)} can be refunded on this payment`);
    const newRefunded = addMoney(p.amountRefunded.toFixed(2), amount);
    const full = compareMoney(newRefunded, p.amount.toFixed(2)) === 0;
    const moved = await tx.payment.updateMany({ where: { id: paymentId, amountRefunded: p.amountRefunded }, data: { amountRefunded: newRefunded, status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
    if (!moved.count) throw new AppError('CONFLICT', 'Another refund is in progress for this payment. Please retry.');
    if (p.bookingId) await tx.booking.update({ where: { id: p.bookingId }, data: { amountRefunded: { increment: amount } } });
    const toWallet = to === 'WALLET' || p.provider === 'WALLET';
    let cashOut: { shiftId: string; branchId: string } | null = null;
    if (!toWallet && p.provider === 'MANUAL' && p.method === 'CASH') {
      // Cash goes back out of the refunding staff member's drawer, so the shift still reconciles.
      const branchId = p.bookingId ? (await tx.booking.findFirstOrThrow({ where: { id: p.bookingId }, select: { branchId: true } })).branchId : p.orderId ? (await tx.order.findFirstOrThrow({ where: { id: p.orderId }, select: { branchId: true } })).branchId : null;
      const shift = actor.type === 'STAFF' && branchId ? await tx.staffShift.findFirst({ where: { staffId: actor.id!, status: 'OPEN', branchId }, select: { id: true } }) : null;
      if (!shift || !branchId) throw new AppError('CONFLICT', 'Open your shift (cash drawer) to give cash back, or refund to the customer wallet');
      cashOut = { shiftId: shift.id, branchId };
    }
    const refund = await tx.refund.create({
      data: { tenantId: requireTenantId(), paymentId, bookingId: p.bookingId, amount, reason: reason.slice(0, 500), status: toWallet ? 'PROCESSED' : 'PENDING', idempotencyKey, initiatedById: actor.type === 'STAFF' ? actor.id : null, processedAt: toWallet ? new Date() : null },
    });
    if (cashOut) {
      await tx.cashTransaction.create({ data: { tenantId: requireTenantId(), branchId: cashOut.branchId, shiftId: cashOut.shiftId, paymentId, type: 'REFUND', amount: `-${amount}`, reason: reason.slice(0, 255), createdById: actor.id } });
    }
    if (toWallet) {
      if (!p.userId) throw new AppError('CONFLICT', 'This payment has no customer wallet to refund to');
      await tx.user.updateMany({ where: { id: p.userId }, data: { walletBalance: { increment: amount } } });
      const u = await tx.user.findFirstOrThrow({ where: { id: p.userId }, select: { walletBalance: true } });
      await tx.walletTransaction.create({ data: { tenantId: requireTenantId(), userId: p.userId, type: 'REFUND', amount, balanceAfter: u.walletBalance, paymentId, bookingId: p.bookingId, reason: reason.slice(0, 255), idempotencyKey: `refund-${refund.id}`, actorId: actor.type === 'STAFF' ? actor.id : null } });
    }
    return { refund, p, toWallet };
  });

  await audit({ action: 'payment.refund_initiated', entityType: 'payment', entityId: paymentId, after: { refundId: reserved.refund.id, amount, to: reserved.toWallet ? 'WALLET' : 'ORIGINAL' } });
  if (reserved.toWallet) {
    await notifyRefund(reserved.refund.id);
    return { refundId: reserved.refund.id, status: 'PROCESSED' };
  }
  if (reserved.p.provider === 'MANUAL') {
    // Taken at the counter, returned at the counter: cash from the drawer (recorded above), UPI/card by staff.
    await db().refund.update({ where: { id: reserved.refund.id }, data: { status: 'PROCESSED', processedAt: new Date() } });
    return { refundId: reserved.refund.id, status: 'PROCESSED' };
  }
  return submitRefund(reserved.refund.id);
}

/** Sends a PENDING refund to Razorpay (also used by the retry sweep and the admin "retry" action). */
export async function submitRefund(refundId: string): Promise<{ refundId: string; status: string }> {
  const r = await db().refund.findFirstOrThrow({ where: { id: refundId }, include: { payment: true } });
  if (r.status !== 'PENDING' || r.providerRefundId) return { refundId, status: r.status };
  if (!r.payment.providerPaymentId) throw new AppError('CONFLICT', 'Payment has no Razorpay id');
  try {
    const rz = await razorpay.refund(await requireRazorpay(), r.payment.providerPaymentId, Number(toPaise(r.amount.toFixed(2))), r.idempotencyKey, { refundId, bookingId: r.bookingId ?? '' });
    const processed = rz.status === 'processed';
    await db().refund.update({ where: { id: refundId }, data: { providerRefundId: rz.id, ...(processed ? { status: 'PROCESSED', processedAt: new Date() } : {}) } });
    await notifyRefund(refundId);
    return { refundId, status: processed ? 'PROCESSED' : 'PENDING' };
  } catch (err) {
    if (err instanceof RazorpayError && err.retryable) {
      logger.warn({ refundId, err: err.message }, 'refund submission failed; will retry');
      return { refundId, status: 'PENDING' };
    }
    await failRefund(refundId, err instanceof Error ? err.message : 'Refund failed');
    return { refundId, status: 'FAILED' };
  }
}

/** Provider rejected the refund: release the reserved amount so it can be retried or refunded another way. */
export async function failRefund(refundId: string, reason: string) {
  await db().$transaction(async (tx) => {
    const r = await tx.refund.findFirstOrThrow({ where: { id: refundId } });
    if (r.status === 'FAILED') return;
    const moved = await tx.refund.updateMany({ where: { id: refundId, status: r.status }, data: { status: 'FAILED', failureReason: reason.slice(0, 255) } });
    if (!moved.count) return;
    const p = await tx.payment.findFirstOrThrow({ where: { id: r.paymentId } });
    const left = subtractMoney(p.amountRefunded.toFixed(2), r.amount.toFixed(2));
    await tx.payment.update({ where: { id: p.id }, data: { amountRefunded: left, status: compareMoney(left, '0.00') === 0 ? 'CAPTURED' : 'PARTIALLY_REFUNDED' } });
    if (r.bookingId) await tx.booking.update({ where: { id: r.bookingId }, data: { amountRefunded: { decrement: r.amount } } });
  });
  await audit({ action: 'payment.refund_failed', entityType: 'refund', entityId: refundId, after: { reason } });
}

/** Retry a FAILED refund: reserve the amount again and resubmit with the SAME idempotency key. */
export async function retryRefund(refundId: string) {
  const r = await db().refund.findFirstOrThrow({ where: { id: refundId } });
  if (r.status !== 'FAILED') throw new AppError('CONFLICT', 'Only failed refunds can be retried');
  await db().$transaction(async (tx) => {
    const p = await tx.payment.findFirstOrThrow({ where: { id: r.paymentId } });
    const newRefunded = addMoney(p.amountRefunded.toFixed(2), r.amount.toFixed(2));
    if (compareMoney(newRefunded, p.amount.toFixed(2)) > 0) throw new AppError('CONFLICT', 'This payment has already been refunded in another way');
    await tx.payment.update({ where: { id: p.id }, data: { amountRefunded: newRefunded, status: compareMoney(newRefunded, p.amount.toFixed(2)) === 0 ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
    if (r.bookingId) await tx.booking.update({ where: { id: r.bookingId }, data: { amountRefunded: { increment: r.amount } } });
    await tx.refund.update({ where: { id: refundId }, data: { status: 'PENDING', failureReason: null, providerRefundId: null } });
  });
  await audit({ action: 'payment.refund_retried', entityType: 'refund', entityId: refundId });
  return submitRefund(refundId);
}

export async function markRefundProcessed(providerRefundId: string) {
  const r = await db().refund.findFirst({ where: { providerRefundId } });
  if (!r || r.status === 'PROCESSED') return;
  await db().refund.update({ where: { id: r.id }, data: { status: 'PROCESSED', processedAt: new Date() } });
}

async function notifyRefund(refundId: string) {
  const r = await db().refund.findFirst({ where: { id: refundId }, include: { payment: { select: { userId: true, provider: true } }, booking: { select: { bookingNumber: true } } } });
  if (!r?.payment.userId) return;
  const toWallet = r.payment.provider === 'WALLET' || (await db().walletTransaction.count({ where: { idempotencyKey: `refund-${refundId}` } })) > 0;
  await notifyCustomer({
    userId: r.payment.userId,
    templateKey: 'refund_processed',
    params: [rupees(r.amount.toFixed(2)), r.booking ? `booking ${r.booking.bookingNumber}` : 'your payment', toWallet ? 'cafe wallet (available now)' : 'original payment method'],
    title: 'Refund initiated',
    data: { refundId },
  });
}

/**
 * Refunds `amount` across a booking's captured payments, newest first. Used by cancellations.
 */
export async function refundBooking(bookingId: string, amount: string, reason: string, to: 'ORIGINAL' | 'WALLET', actor: Actor, keyPrefix: string) {
  let remaining = amount;
  const payments = await db().payment.findMany({ where: { bookingId, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } }, orderBy: { capturedAt: 'desc' } });
  const results = [];
  for (const p of payments) {
    if (compareMoney(remaining, '0.00') <= 0) break;
    const refundable = subtractMoney(p.amount.toFixed(2), p.amountRefunded.toFixed(2));
    const part = compareMoney(remaining, refundable) <= 0 ? remaining : refundable;
    if (compareMoney(part, '0.00') <= 0) continue;
    results.push(await refundPayment(p.id, part, reason, to, actor, `${keyPrefix}-${p.id}`));
    remaining = subtractMoney(remaining, part);
  }
  if (compareMoney(remaining, '0.00') > 0) throw new AppError('VALIDATION_FAILED', `Only ${rupees(subtractMoney(amount, remaining))} could be refunded`);
  return results;
}

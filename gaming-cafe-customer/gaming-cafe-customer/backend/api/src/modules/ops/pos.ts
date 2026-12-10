import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { addMinutes, addMoney, ceilToSlot, changeDue, compareMoney, floorToSlot, fromPaise, percentOf, signedCash, subtractMoney, toPaise } from '@gcs/shared';
import type { DiscountInput, PosSaleInput, TenderInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { currentStaff } from '../auth/middleware.js';
import { foodLines, loadBookableStation, priceSession } from '../booking/quote.js';
import { rupees, type Actor } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { applyCapture, earnLoyalty, runCaptureHooks } from '../payments/engine.js';
import { razorpay, requireRazorpay, RazorpayError } from '../payments/razorpay.js';
import { assertBranchAccess, db, emitBooking, emitOrder } from './common.js';
import { billSettleable, loadBill, type Bill, type BillTarget } from './invoices.js';
import { createOrder } from './orders.js';
import { startWalkIn } from './sessions.js';
import { openShift } from './shifts.js';
import { maybeRewardReferral } from '../growth/referrals.js';

/**
 * Point of sale. Money rules:
 *  - amounts come from the bill in the database; tenders may not exceed what is due (no silent overpayment);
 *  - cash goes into the receiving staff member's open shift (drawer) as a SALE cash movement, so the drawer
 *    can be reconciled at close; UPI/card keep their reference; wallet is a conditional atomic debit;
 *  - all tenders of one collection are written in one transaction with an optimistic lock on the bill;
 *  - "online" at the counter is a Razorpay Payment Link (QR on screen + WhatsApp), confirmed only by Razorpay.
 */

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const PAYMENT_LINK_MINUTES = 60;

/* ---------------------------------------------------------------- customers ----------------------------------------- */

export async function resolveCustomer(c: PosSaleInput['customer']): Promise<{ userId: string | null; name: string | null; phone: string | null; created: boolean }> {
  if (!c) return { userId: null, name: null, phone: null, created: false };
  if ('userId' in c) {
    const u = await db().user.findFirst({ where: { id: c.userId, staff: { is: null } }, select: { id: true, name: true, phone: true, status: true } });
    if (!u) throw new AppError('NOT_FOUND', 'Customer not found');
    if (u.status !== 'ACTIVE') throw new AppError('CONFLICT', 'This customer account is blocked');
    return { userId: u.id, name: u.name, phone: u.phone, created: false };
  }
  const existing = await db().user.findFirst({ where: { phone: c.phone }, select: { id: true, name: true, phone: true, status: true } });
  if (existing) {
    if (existing.status !== 'ACTIVE') throw new AppError('CONFLICT', 'This customer account is blocked');
    if (!existing.name && c.name) await db().user.update({ where: { id: existing.id }, data: { name: c.name } });
    return { userId: existing.id, name: existing.name ?? c.name ?? null, phone: existing.phone, created: false };
  }
  try {
    const u = await db().user.create({ data: { tenantId: requireTenantId(), phone: c.phone, name: c.name ?? null, referralCode: randomBytes(4).toString('hex').toUpperCase() } });
    await audit({ action: 'customer.registered_at_counter', entityType: 'user', entityId: u.id });
    return { userId: u.id, name: u.name, phone: u.phone, created: true };
  } catch (e) {
    if (!isUnique(e)) throw e;
    return resolveCustomer(c); // registered concurrently
  }
}

/* ---------------------------------------------------------------- discounts ----------------------------------------- */

/** Manual discount at the counter. Staff without pricing:manage are limited to the cafe's staff discount limit. */
export async function applyDiscount(target: BillTarget, d: DiscountInput, actor: Actor): Promise<string> {
  const bill = await loadBill(target);
  if (!billSettleable(bill)) throw new AppError('CONFLICT', 'This bill can no longer be changed');
  const amount = d.type === 'PERCENT' ? percentOf(bill.gross, d.value) : d.value;
  if (compareMoney(amount, '0.00') <= 0) throw new AppError('VALIDATION_FAILED', 'Discount must be more than 0', [{ path: 'discount', message: 'Too small' }]);
  if (compareMoney(amount, bill.balance) > 0) throw new AppError('VALIDATION_FAILED', `At most ${rupees(bill.balance)} can be discounted (the rest is already paid)`, [{ path: 'discount', message: 'More than the balance' }]);
  const priorManual = bill.kind === 'BOOKING' ? String((bill.meta.discounts as { manual: string }).manual) : bill.discount;
  const staff = currentStaff();
  if (!staff.permissions.includes('pricing:manage')) {
    const limit = requireTenant().operations.staffDiscountLimitPercent;
    const cap = percentOf(bill.gross, String(limit));
    if (compareMoney(addMoney(priorManual, amount), cap) > 0) {
      throw new AppError('FORBIDDEN', `Discounts above ${limit}% need a manager`, [{ path: 'discount', message: 'Over your limit' }]);
    }
  }
  await db().$transaction(async (tx) => {
    if (bill.kind === 'BOOKING') {
      const b = await tx.booking.findFirstOrThrow({ where: { id: bill.id } });
      const snap = b.pricingSnapshot as Record<string, unknown> & { manualDiscounts?: unknown[] };
      const moved = await tx.booking.updateMany({
        where: { id: b.id, version: b.version },
        data: {
          discountTotal: addMoney(b.discountTotal.toFixed(2), amount),
          total: subtractMoney(b.total.toFixed(2), amount),
          version: { increment: 1 },
          pricingSnapshot: { ...snap, manualDiscounts: [...(snap.manualDiscounts ?? []), { amount, type: d.type, value: d.value, reason: d.reason, by: actor.id, at: new Date().toISOString() }] } as Prisma.InputJsonValue,
        },
      });
      if (!moved.count) throw new AppError('CONFLICT', 'This bill was just updated. Please try again.');
      await tx.bookingStatusHistory.create({ data: { tenantId: requireTenantId(), bookingId: b.id, fromStatus: b.status, toStatus: b.status, actorType: actor.type, actorId: actor.id, reason: `Discount ${rupees(amount)}: ${d.reason}`.slice(0, 500), metadata: { discount: amount } } });
    } else {
      const o = await tx.order.findFirstOrThrow({ where: { id: bill.id } });
      const moved = await tx.order.updateMany({ where: { id: o.id, version: o.version }, data: { discount: addMoney(o.discount.toFixed(2), amount), total: subtractMoney(o.total.toFixed(2), amount), version: { increment: 1 } } });
      if (!moved.count) throw new AppError('CONFLICT', 'This bill was just updated. Please try again.');
    }
  });
  await audit({ action: 'pos.discount', entityType: bill.kind === 'BOOKING' ? 'booking' : 'order', entityId: bill.id, after: { amount, type: d.type, value: d.value, reason: d.reason } });
  return amount;
}

/* ---------------------------------------------------------------- payments ------------------------------------------ */

async function openShiftFor(staffId: string, branchId: string) {
  return db().staffShift.findFirst({ where: { staffId, status: 'OPEN', branchId }, select: { id: true } });
}

/**
 * Cash goes into the signed-in member's drawer. If they have no shift open at this branch yet, one is opened for them
 * (opening float ₹0, audited as an automatic opening) so the counter never has to stop to open a shift first; the
 * float can be corrected with a cash deposit and the count is reconciled at close as usual.
 */
export async function ensureCashShift(branchId: string) {
  const staffId = currentStaff().staffId;
  const here = await openShiftFor(staffId, branchId);
  if (here) return { id: here.id, autoOpened: false };
  const elsewhere = await db().staffShift.findFirst({ where: { staffId, status: 'OPEN' }, select: { branch: { select: { name: true } } } });
  if (elsewhere) throw new AppError('CONFLICT', `Your cash drawer is open at ${elsewhere.branch.name}. Close that shift before taking cash at this branch.`, [{ path: 'payments', message: 'Shift open at another branch' }]);
  const id = await openShift(staffId, { branchId, openingCash: '0.00', notes: 'Opened automatically for a cash payment' });
  return { id, autoOpened: true };
}

/** Methods whose reference (UPI UTR / bank transfer UTR) identifies one transaction and may be recorded only once. */
const UNIQUE_REFERENCE_METHODS = new Set(['UPI', 'BANK_TRANSFER']);

/**
 * Duplicate-payment guard: a UPI or bank transfer reference already recorded in this cafe (or twice in the same
 * request) is refused, so the same transfer cannot be counted against two bills or twice against one.
 */
export async function assertNewReferences(tenders: TenderInput[]) {
  const refs = tenders.filter((t) => UNIQUE_REFERENCE_METHODS.has(t.method) && t.reference).map((t) => `${t.method}:${t.reference!.toUpperCase()}`);
  if (new Set(refs).size !== refs.length) throw new AppError('VALIDATION_FAILED', 'The same transaction reference is entered twice', [{ path: 'payments', message: 'Duplicate reference' }]);
  for (const t of tenders) {
    if (!UNIQUE_REFERENCE_METHODS.has(t.method) || !t.reference) continue;
    const clash = await db().payment.findFirst({
      where: { method: t.method as 'UPI' | 'BANK_TRANSFER', provider: 'MANUAL', status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] }, OR: [{ metadata: { path: '$.reference', equals: t.reference } }, { metadata: { path: '$.reference', equals: t.reference.toUpperCase() } }] },
      select: { booking: { select: { bookingNumber: true } }, order: { select: { orderNumber: true } } },
    });
    if (clash) {
      const where = clash.booking?.bookingNumber ?? clash.order?.orderNumber;
      throw new AppError('CONFLICT', `Reference ${t.reference} was already recorded${where ? ` for ${where}` : ''}`, [{ path: 'payments', message: 'Duplicate reference' }]);
    }
  }
}

/** Staff without pricing:manage may discount at most the cafe's staff discount limit of the gross. */
export function assertDiscountWithinLimit(discount: string, gross: string) {
  if (currentStaff().permissions.includes('pricing:manage')) return;
  const limit = requireTenant().operations.staffDiscountLimitPercent;
  if (compareMoney(discount, percentOf(gross, String(limit))) > 0) throw new AppError('FORBIDDEN', `Discounts above ${limit}% need a manager`, [{ path: 'discount', message: 'Over your limit' }]);
}

/** Checks tenders before anything is written (cash drawer open, wallet balance, no overpayment, no reused reference). */
export async function validateTenders(tenders: TenderInput[], due: string, ctx: { branchId: string; userId: string | null }) {
  if (tenders.some((t) => t.method === 'ONLINE')) throw new AppError('VALIDATION_FAILED', 'For online payment, send a payment link', [{ path: 'payments', message: 'Use a payment link' }]);
  const sum = addMoney('0.00', ...tenders.map((t) => t.amount));
  if (compareMoney(sum, due) > 0) throw new AppError('VALIDATION_FAILED', `Only ${rupees(due)} is due`, [{ path: 'payments', message: 'More than the balance' }]);
  await assertNewReferences(tenders);
  if (tenders.some((t) => t.method === 'CASH')) await ensureCashShift(ctx.branchId);
  const wallet = addMoney('0.00', ...tenders.filter((t) => t.method === 'WALLET').map((t) => t.amount));
  if (compareMoney(wallet, '0.00') > 0) {
    if (!ctx.userId) throw new AppError('VALIDATION_FAILED', 'Wallet payments need a customer', [{ path: 'payments', message: 'No customer' }]);
    const u = await db().user.findFirstOrThrow({ where: { id: ctx.userId }, select: { walletBalance: true } });
    if (compareMoney(u.walletBalance.toFixed(2), wallet) < 0) throw new AppError('VALIDATION_FAILED', `Wallet balance is ${rupees(u.walletBalance.toFixed(2))}`, [{ path: 'payments', message: 'Not enough in wallet' }]);
  }
  return sum;
}

export interface CollectResult {
  paymentIds: string[];
  collected: string;
  change: string;
}

/** Records counter payments (cash/UPI/card/wallet, split across up to five tenders) against a bill. */
export async function collectPayments(target: BillTarget, tenders: TenderInput[], actor: Actor): Promise<CollectResult> {
  const bill = await loadBill(target);
  if (!billSettleable(bill)) throw new AppError('CONFLICT', 'This bill cannot take payments');
  if (compareMoney(bill.balance, '0.00') <= 0) throw new AppError('CONFLICT', 'Nothing is due on this bill');
  await assertBranchAccess(bill.branchId);
  const sum = await validateTenders(tenders, bill.balance, { branchId: bill.branchId, userId: bill.userId });
  const staffId = actor.id ?? currentStaff().staffId;
  const now = new Date();
  let change = '0.00';

  const ids = await db().$transaction(async (tx) => {
    const tenantId = requireTenantId();
    // Optimistic lock on the bill so two counters cannot both collect the same balance.
    if (bill.kind === 'BOOKING') {
      const b = await tx.booking.findFirstOrThrow({ where: { id: bill.id } });
      const due = subtractMoney(b.total.toFixed(2), subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2)));
      if (compareMoney(sum, due) > 0) throw new AppError('CONFLICT', 'The bill changed. Please refresh.');
      const moved = await tx.booking.updateMany({ where: { id: b.id, version: b.version }, data: { amountPaid: { increment: sum }, version: { increment: 1 } } });
      if (!moved.count) throw new AppError('CONFLICT', 'This bill was just updated. Please try again.');
    } else {
      const o = await tx.order.findFirstOrThrow({ where: { id: bill.id } });
      const moved = await tx.order.updateMany({ where: { id: o.id, version: o.version }, data: { amountPaid: { increment: sum }, version: { increment: 1 } } });
      if (!moved.count) throw new AppError('CONFLICT', 'This bill was just updated. Please try again.');
    }
    const shift = await tx.staffShift.findFirst({ where: { staffId, status: 'OPEN', branchId: bill.branchId }, select: { id: true } });
    const out: string[] = [];
    for (const t of tenders) {
      const base = {
        tenantId,
        purpose: bill.kind === 'BOOKING' ? ('BOOKING' as const) : ('ORDER' as const),
        status: 'CAPTURED' as const,
        bookingId: bill.kind === 'BOOKING' ? bill.id : null,
        orderId: bill.kind === 'ORDER' ? bill.id : null,
        userId: bill.userId,
        amount: t.amount,
        capturedAt: now,
        receivedById: staffId,
        shiftId: shift?.id ?? null,
      };
      if (t.method === 'WALLET') {
        const debited = await tx.user.updateMany({ where: { id: bill.userId!, walletBalance: { gte: t.amount } }, data: { walletBalance: { decrement: t.amount } } });
        if (!debited.count) throw new AppError('CONFLICT', 'Wallet balance changed. Please refresh.');
        const p = await tx.payment.create({ data: { ...base, method: 'WALLET', provider: 'WALLET' } });
        const u = await tx.user.findFirstOrThrow({ where: { id: bill.userId! }, select: { walletBalance: true } });
        await tx.walletTransaction.create({ data: { tenantId, userId: bill.userId!, type: 'DEBIT', amount: `-${t.amount}`, balanceAfter: u.walletBalance, paymentId: p.id, bookingId: base.bookingId, reason: `Paid at the counter for ${bill.number}`, idempotencyKey: `pay-${p.id}`, actorId: staffId } });
        out.push(p.id);
        continue;
      }
      if (t.method === 'CASH') {
        if (!shift) throw new AppError('CONFLICT', 'Open your shift (cash drawer) before taking cash');
        const tendered = t.tendered && compareMoney(t.tendered, t.amount) > 0 ? t.tendered : t.amount;
        change = addMoney(change, changeDue(tendered, t.amount));
        const p = await tx.payment.create({ data: { ...base, method: 'CASH', provider: 'MANUAL', metadata: { tendered, change: changeDue(tendered, t.amount) } } });
        await tx.cashTransaction.create({ data: { tenantId, branchId: bill.branchId, shiftId: shift.id, paymentId: p.id, type: 'SALE', amount: signedCash('SALE', t.amount), reason: `Payment for ${bill.number}`, createdById: staffId } });
        out.push(p.id);
        continue;
      }
      const method = t.method === 'UPI' || t.method === 'BANK_TRANSFER' ? t.method : 'CARD';
      const p = await tx.payment.create({ data: { ...base, method, provider: 'MANUAL', metadata: { reference: t.reference ? (UNIQUE_REFERENCE_METHODS.has(t.method) ? t.reference.toUpperCase() : t.reference) : null } } });
      out.push(p.id);
    }
    return out;
  });

  await audit({ action: 'pos.payment_collected', entityType: bill.kind === 'BOOKING' ? 'booking' : 'order', entityId: bill.id, after: { tenders: tenders.map((t) => ({ method: t.method, amount: t.amount })), total: sum } });
  for (const id of ids) {
    if (bill.kind === 'BOOKING' && bill.userId) {
      const p = await db().payment.findFirstOrThrow({ where: { id }, select: { amount: true } });
      // Same rule as online payments: every captured payment on a booking earns points (wallet top-ups do not).
      await earnLoyalty(bill.id, id, p.amount.toFixed(2)).catch((err: unknown) => logger.warn({ err: (err as Error).message }, 'loyalty earn failed'));
    }
    await runCaptureHooks(id);
  }
  if (bill.kind === 'BOOKING') await maybeRewardReferral(bill.id).catch(() => false);
  if (bill.userId) {
    await notifyCustomer({ userId: bill.userId, templateKey: 'payment_received', params: [rupees(sum), bill.kind === 'BOOKING' ? `booking ${bill.number}` : `order ${bill.number}`], title: 'Payment received', data: { [bill.kind === 'BOOKING' ? 'bookingId' : 'orderId']: bill.id } });
  }
  return { paymentIds: ids, collected: sum, change };
}

/* ------------------------------------------------------------ payment links ------------------------------------------ */

/**
 * Online payment at the counter: a Razorpay Payment Link for the balance, shown as a QR on the POS screen and sent on
 * WhatsApp. An open link for the same amount is reused; links for an old amount are cancelled first.
 */
export async function createPaymentLink(target: BillTarget, actor: Actor) {
  const bill = await loadBill(target);
  if (!billSettleable(bill)) throw new AppError('CONFLICT', 'This bill cannot take payments');
  if (compareMoney(bill.balance, '0.00') <= 0) throw new AppError('CONFLICT', 'Nothing is due on this bill');
  await assertBranchAccess(bill.branchId);
  const creds = await requireRazorpay();
  const open = await db().payment.findMany({ where: { status: 'CREATED', provider: 'RAZORPAY', providerOrderId: { startsWith: 'plink_' }, ...(bill.kind === 'BOOKING' ? { bookingId: bill.id } : { orderId: bill.id }) } });
  for (const p of open) {
    const md = (p.metadata ?? {}) as { shortUrl?: string; expiresAt?: string };
    if (compareMoney(p.amount.toFixed(2), bill.balance) === 0 && md.expiresAt && new Date(md.expiresAt) > addMinutes(new Date(), 5)) {
      return { paymentId: p.id, shortUrl: md.shortUrl!, amount: bill.balance, qrSvg: await QRCode.toString(md.shortUrl!, { type: 'svg', margin: 1, width: 240 }), reused: true, sent: false };
    }
    await cancelLink(p.id, 'Replaced by a new payment link');
  }
  const expiresAt = addMinutes(new Date(), PAYMENT_LINK_MINUTES);
  const payment = await db().payment.create({
    data: { tenantId: requireTenantId(), purpose: bill.kind === 'BOOKING' ? 'BOOKING' : 'ORDER', method: 'ONLINE', provider: 'RAZORPAY', status: 'CREATED', bookingId: bill.kind === 'BOOKING' ? bill.id : null, orderId: bill.kind === 'ORDER' ? bill.id : null, userId: bill.userId, amount: bill.balance, receivedById: actor.type === 'STAFF' ? actor.id : null },
  });
  let link;
  try {
    link = await razorpay.createPaymentLink(creds, {
      amountPaise: Number(toPaise(bill.balance)),
      referenceId: payment.id,
      description: `${requireTenant().name}: ${bill.kind === 'BOOKING' ? 'booking' : 'order'} ${bill.number}`,
      contact: bill.customerPhone,
      name: bill.customerName,
      expireBy: Math.floor(expiresAt.getTime() / 1000),
      notes: { paymentId: payment.id, bill: bill.number },
    });
  } catch (err) {
    await db().payment.update({ where: { id: payment.id }, data: { status: 'FAILED', failedAt: new Date(), failureReason: (err as Error).message.slice(0, 500) } });
    throw err instanceof RazorpayError ? new AppError('CONFLICT', `Razorpay could not create the link: ${err.message}`) : err;
  }
  await db().payment.update({ where: { id: payment.id }, data: { providerOrderId: link.id, metadata: { shortUrl: link.short_url, expiresAt: expiresAt.toISOString() } } });
  await db().paymentAttempt.create({ data: { tenantId: requireTenantId(), paymentId: payment.id, attemptNo: 1, status: 'CREATED', providerOrderId: link.id } });
  let sent = false;
  if (bill.userId) sent = Boolean(await notifyCustomer({ userId: bill.userId, templateKey: 'payment_link', params: [rupees(bill.balance), bill.number, link.short_url], title: 'Payment link', data: { paymentId: payment.id } }));
  await audit({ action: 'pos.payment_link_created', entityType: 'payment', entityId: payment.id, after: { amount: bill.balance, bill: bill.number } });
  return { paymentId: payment.id, shortUrl: link.short_url, amount: bill.balance, qrSvg: await QRCode.toString(link.short_url, { type: 'svg', margin: 1, width: 240 }), reused: false, sent };
}

async function cancelLink(paymentId: string, reason: string) {
  const p = await db().payment.findFirstOrThrow({ where: { id: paymentId } });
  if (p.status !== 'CREATED' || !p.providerOrderId) return;
  try {
    await razorpay.cancelPaymentLink(await requireRazorpay(), p.providerOrderId);
  } catch (err) {
    // Already paid in the meantime? Then apply it instead of cancelling.
    const state = await checkPaymentLink(paymentId);
    if (state.status === 'CAPTURED') throw new AppError('CONFLICT', 'The customer just paid the previous link. Please refresh.');
    logger.warn({ paymentId, err: (err as Error).message }, 'could not cancel payment link');
  }
  await db().payment.updateMany({ where: { id: paymentId, status: 'CREATED' }, data: { status: 'FAILED', failedAt: new Date(), failureReason: reason } });
}

/** Asks Razorpay about a payment link and applies the payment if it was paid (button + maintenance sweep). */
export async function checkPaymentLink(paymentId: string): Promise<{ status: string }> {
  const p = await db().payment.findFirst({ where: { id: paymentId } });
  if (!p || !p.providerOrderId?.startsWith('plink_')) throw new AppError('NOT_FOUND', 'Payment link not found');
  if (p.status !== 'CREATED') return { status: p.status };
  const link = await razorpay.fetchPaymentLink(await requireRazorpay(), p.providerOrderId);
  const paid = link.payments?.find((x) => x.status === 'captured');
  if (link.status === 'paid' && paid) {
    const r = await applyCapture(p.id, { providerPaymentId: paid.payment_id, amountPaise: paid.amount, method: paid.method ?? 'online' }, { type: 'SYSTEM', id: null });
    return { status: r.paymentStatus };
  }
  if (link.status === 'cancelled' || link.status === 'expired') {
    await db().payment.updateMany({ where: { id: p.id, status: 'CREATED' }, data: { status: 'FAILED', failedAt: new Date(), failureReason: `Payment link ${link.status}` } });
    return { status: 'FAILED' };
  }
  return { status: 'CREATED' };
}

/* ------------------------------------------------------------------ UPI QR ------------------------------------------- */

/** Exact-amount UPI QR for the branch's UPI ID (staff confirm receipt and record it as a UPI payment). */
export async function upiQr(branchId: string, amount: string, reference: string) {
  const branch = await db().branch.findFirstOrThrow({ where: { id: branchId }, select: { upiVpa: true, name: true } });
  if (!branch.upiVpa) throw new AppError('CONFLICT', 'Add the branch UPI ID in Branches to show a UPI QR');
  if (compareMoney(amount, '0.00') <= 0) throw new AppError('VALIDATION_FAILED', 'Amount must be more than 0');
  const params = new URLSearchParams({ pa: branch.upiVpa, pn: requireTenant().name.slice(0, 50), am: fromPaise(toPaise(amount)), cu: 'INR', tn: reference.slice(0, 50) });
  const uri = `upi://pay?${params.toString().replace(/\+/g, '%20')}`;
  return { uri, vpa: branch.upiVpa, qrSvg: await QRCode.toString(uri, { type: 'svg', margin: 1, width: 240 }) };
}

/* ------------------------------------------------------------------- sales ------------------------------------------- */

/** Price of a walk-in sale before anything is written (POS screen preview). */
export async function previewSale(body: PosSaleInput) {
  await assertBranchAccess(body.branchId);
  const now = new Date();
  const food = await foodLines(db(), body.food);
  let session = '0.00';
  if (body.session) {
    const station = await loadBookableStation(db(), body.session.stationId, body.session.players, floorToSlot(now), ceilToSlot(addMinutes(now, body.session.durationMinutes)));
    session = (await priceSession(db(), station, floorToSlot(now), body.session.durationMinutes, body.session.players)).subtotal;
  }
  const foodTotal = addMoney('0.00', ...food.map((f) => f.lineTotal));
  const gross = addMoney(session, foodTotal);
  const discount = body.discount ? (body.discount.type === 'PERCENT' ? percentOf(gross, body.discount.value) : body.discount.value) : '0.00';
  if (compareMoney(discount, gross) > 0) throw new AppError('VALIDATION_FAILED', 'Discount is more than the bill', [{ path: 'discount', message: 'Too much' }]);
  return { session, food, foodTotal, gross, discount, total: subtractMoney(gross, discount), endsAt: body.session ? addMinutes(now, body.session.durationMinutes).toISOString() : null };
}

/**
 * Counter sale: a walk-in session (optionally with food) or a food-only sale, an optional discount and optional
 * payments — in that order. Everything is checked before the session is started, so a payment problem (closed
 * drawer, short wallet) is reported before anything is written.
 */
export async function posSale(body: PosSaleInput, actor: Actor): Promise<{ target: BillTarget; bill: Bill; change: string; customerCreated: boolean }> {
  await assertBranchAccess(body.branchId);
  const preview = await previewSale(body);
  const customer = await resolveCustomer(body.customer);
  if (body.payments.length) {
    const sum = await validateTenders(body.payments, preview.total, { branchId: body.branchId, userId: customer.userId });
    if (!body.session && compareMoney(sum, preview.total) !== 0) throw new AppError('VALIDATION_FAILED', `Take the full ${rupees(preview.total)} for a food-only sale`, [{ path: 'payments', message: 'Must equal the total' }]);
  }
  if (body.discount && !currentStaff().permissions.includes('pricing:manage')) {
    const limit = requireTenant().operations.staffDiscountLimitPercent;
    if (compareMoney(preview.discount, percentOf(preview.gross, String(limit))) > 0) throw new AppError('FORBIDDEN', `Discounts above ${limit}% need a manager`, [{ path: 'discount', message: 'Over your limit' }]);
  }

  let target: BillTarget;
  if (body.session) {
    const r = await startWalkIn(
      { branchId: body.branchId, stationId: body.session.stationId, durationMinutes: body.session.durationMinutes, players: body.session.players, userId: customer.userId, customerName: customer.name, customerPhone: customer.phone, food: preview.food, note: body.note ?? null },
      actor,
    );
    target = { bookingId: r.bookingId };
  } else {
    const order = await db().$transaction((tx) => createOrder(tx, { branchId: body.branchId, userId: customer.userId, source: 'POS', status: 'CONFIRMED', food: preview.food, note: body.note ?? null, createdById: actor.id }));
    await audit({ action: 'pos.counter_sale', entityType: 'order', entityId: order.id, after: { total: order.total.toFixed(2) } });
    await emitOrder(order.id);
    target = { orderId: order.id };
  }
  if (body.discount) await applyDiscount(target, body.discount, actor);
  let change = '0.00';
  if (body.payments.length) change = (await collectPayments(target, body.payments, actor)).change;
  if ('bookingId' in target) await emitBooking(target.bookingId);
  return { target, bill: await loadBill(target), change, customerCreated: customer.created };
}

/** Adds food to a booking's bill from the counter (sent to the kitchen once the session has started). */
export async function addFoodToBooking(bookingId: string, food: PosSaleInput['food'], note: string | undefined, actor: Actor, source: 'POS' | 'IN_SESSION') {
  const b = await db().booking.findFirst({ where: { id: bookingId }, include: { gameSession: { select: { id: true, status: true } } } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  const lines = await foodLines(db(), food);
  const running = b.status === 'IN_PROGRESS' || b.status === 'CHECKED_IN';
  const order = await db().$transaction((tx) =>
    createOrder(tx, { branchId: b.branchId, bookingId, sessionId: b.gameSession?.status !== 'ENDED' ? (b.gameSession?.id ?? null) : null, userId: b.userId, source, status: running || b.status === 'COMPLETED' ? 'CONFIRMED' : 'PENDING', food: lines, note: note ?? null, createdById: actor.type === 'STAFF' ? actor.id : null }),
  );
  await audit({ action: 'order.added_to_booking', entityType: 'order', entityId: order.id, after: { bookingId, total: order.total.toFixed(2), source } });
  await emitOrder(order.id, { byCustomer: actor.type === 'CUSTOMER' });
  await emitBooking(bookingId);
  return { orderId: order.id, orderNumber: order.orderNumber, total: order.total.toFixed(2), status: order.status };
}

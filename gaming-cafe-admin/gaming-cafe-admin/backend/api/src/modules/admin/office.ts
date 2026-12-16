import { randomBytes } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { Router } from 'express';
import { addMoney, allocateTenders, bookingMoney, bookingPaymentStatus, compareMoney, fromPaise, localIsoDate, percentOf, subtractMoney, toPaise, zonedDayRange } from '@gcs/shared';
import { officeBookingSchema, officeQuoteSchema, type OfficeBookingInput } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { idempotencyKeyOf, idempotent } from '../../http/middleware/idempotency.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { assertWithinLimit } from '../../tenancy/plan.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { cancelBooking, freeAlternatives, reserveBooking, slotTakenMessage } from '../booking/engine.js';
import { buildQuote, type BookingQuote } from '../booking/quote.js';
import { rupees } from '../booking/state.js';
import { accessibleBranchIds, assertBranchAccess, db, emitBooking, staffActor } from '../ops/common.js';
import { applyDiscount, assertDiscountWithinLimit, collectPayments, validateTenders } from '../ops/pos.js';
import { idParam, plain } from './crud.js';

/**
 * Front-office booking desk: price check, booking for a phone / walk-in customer (one or several stations for the
 * same slot) with an optional discount and payment taken on the spot, the payment receipt, the list of bookings
 * waiting for payment, and the refund register.
 *
 * Money rules are the counter's (ops/pos.ts): a booking is only "paid" through recorded payment rows; cash needs the
 * collector's open shift; UPI / bank transfer need a reference that has not been used before.
 */
export const officeRouter: Router = Router();

/** 870 → "2:30 PM" (minutes from local midnight). */
const clock = (m: number) => { const h = Math.floor((m % 1440) / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

const ACTIVE_FOR_COLLECTION = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'] as const;

/** Splits a discount over several bills in proportion to their totals (the last bill takes the rounding). */
function splitDiscount(amount: string, totals: string[]): string[] {
  const gross = totals.reduce((s, t) => s + toPaise(t), 0n);
  const want = toPaise(amount);
  if (gross <= 0n) return totals.map(() => '0.00');
  let left = want;
  return totals.map((t, i) => {
    if (i === totals.length - 1) return fromPaise(left);
    const share = (want * toPaise(t)) / gross;
    left -= share;
    return fromPaise(share);
  });
}

async function findOrRegisterCustomer(phone: string | undefined, name: string | undefined, customerId?: string) {
  if (customerId) {
    // The customer chosen at "New booking": book exactly that record (the phone must still be theirs).
    const u = await db().user.findFirst({ where: { id: customerId }, select: { id: true, name: true, phone: true, status: true, staff: { select: { id: true } } } });
    if (!u || (phone && u.phone !== phone)) throw new AppError('VALIDATION_FAILED', 'The selected customer does not match this mobile number. Please verify the customer again.', [{ path: 'customerPhone', message: 'Customer changed' }]);
    if (u.status === 'BLOCKED') throw new AppError('FORBIDDEN', 'This customer is blocked');
    return u;
  }
  if (!phone) return null;
  let user = await db().user.findFirst({ where: { phone }, select: { id: true, name: true, status: true, staff: { select: { id: true } } } });
  if (!user) {
    assertWithinLimit('maxCustomers', await db().user.count());
    const created = await db().user.create({ data: { tenantId: requireTenantId(), phone, name: name ?? null, referralCode: randomBytes(4).toString('hex').toUpperCase() } });
    await audit({ action: 'customer.registered_at_counter', entityType: 'user', entityId: created.id, after: { phone, name: name ?? null } });
    user = { id: created.id, name: created.name, status: created.status, staff: null };
  } else if (!user.name && name) {
    await db().user.update({ where: { id: user.id }, data: { name } });
    await audit({ action: 'customer.updated', entityType: 'user', entityId: user.id, after: { name } });
    user.name = name;
  }
  if (user.status === 'BLOCKED') throw new AppError('FORBIDDEN', 'This customer is blocked');
  return user;
}

interface Priced {
  quotes: BookingQuote[];
  gross: string;
  discount: string;
  total: string;
}

type Window = { startMinute: number; durationMinutes: number };
/** One booking to create: a station for one window. */
export interface Line { stationId: string; startMinute: number; durationMinutes: number }

/** Every (window × station) pair, main window first: the order bookings are priced, created and paid in. */
export function bookingLines(stationIds: string[], main: Window, extra: Window[] = []): Line[] {
  const windows = [main, ...extra].sort((a, b) => a.startMinute - b.startMinute);
  for (let i = 1; i < windows.length; i++) {
    if (windows[i - 1]!.startMinute + windows[i - 1]!.durationMinutes > windows[i]!.startMinute) throw new AppError('VALIDATION_FAILED', 'The selected times overlap', [{ path: 'extraWindows', message: 'Overlap' }]);
  }
  return windows.flatMap((w) => stationIds.map((stationId) => ({ stationId, startMinute: w.startMinute, durationMinutes: w.durationMinutes })));
}

/**
 * Prices every line: each station for each selected time (one customer can take several separate times on one
 * setup, or several setups at one time). The coupon, membership hours and snacks apply to the first line only.
 */
async function priceGroup(
  input: { stationIds: string[]; date: string; startMinute: number; durationMinutes: number; extraWindows?: Window[]; players: number; couponCode?: string | undefined; useMembershipHours?: boolean; discount: OfficeBookingInput['discount']; food?: OfficeBookingInput['food'] },
  userId: string | null,
): Promise<Priced> {
  const now = new Date();
  const lines = bookingLines(input.stationIds, input, input.extraWindows);
  const quotes: BookingQuote[] = [];
  for (const [i, line] of lines.entries()) {
    const q = await buildQuote(
      db(),
      { stationId: line.stationId, date: input.date, startMinute: line.startMinute, durationMinutes: line.durationMinutes, players: input.players, couponCode: i === 0 ? input.couponCode : undefined, redeemPoints: 0, useMembershipHours: i === 0 && Boolean(input.useMembershipHours), food: i === 0 ? (input.food ?? []) : [] },
      userId,
      now,
      { staff: true },
    );
    await assertBranchAccess(q.branchId);
    if (quotes[0] && quotes[0].branchId !== q.branchId) throw new AppError('VALIDATION_FAILED', 'Pick stations from one branch', [{ path: 'extraStationIds', message: 'Different branch' }]);
    quotes.push(q);
  }
  // Slot check per line (the database unique constraint still has the final word when booking).
  for (const [i, q] of quotes.entries()) {
    const line = lines[i]!;
    const taken = await db().bookingSlot.findFirst({ where: { stationId: line.stationId, slotStart: { gte: new Date(q.startAt), lt: new Date(q.endAt) } }, select: { id: true } });
    if (!taken) continue;
    // Same rule and wording as the customer side: name the free setups for that window, or ask for another time.
    const alternatives = await freeAlternatives({ date: input.date, startMinute: line.startMinute, durationMinutes: line.durationMinutes, players: input.players, branchId: q.branchId }, input.stationIds);
    const msg = slotTakenMessage(alternatives);
    const several = lines.length > 1;
    throw new AppError('CONFLICT', several ? `${q.stationName} ${clock(line.startMinute)}–${clock(line.startMinute + line.durationMinutes)}: ${msg}` : msg, [{ path: 'stationId', message: 'Slot taken', alternatives, startMinute: line.startMinute, durationMinutes: line.durationMinutes }]);
  }
  const gross = addMoney('0.00', ...quotes.map((q) => q.total));
  const d = input.discount;
  const discount = d ? (d.type === 'PERCENT' ? percentOf(gross, d.value) : d.value) : '0.00';
  if (compareMoney(discount, gross) > 0) throw new AppError('VALIDATION_FAILED', 'Discount is more than the booking total', [{ path: 'discount', message: 'Too much' }]);
  if (d && compareMoney(discount, '0.00') > 0) assertDiscountWithinLimit(discount, gross);
  return { quotes, gross, discount, total: subtractMoney(gross, discount) };
}

/** Snacks the desk can add to a booking: available menu items with picture, price and stock. */
officeRouter.get('/booking-snacks', requirePermission('booking:manage'), async (_req, res) => {
  const items = await db().menuItem.findMany({
    where: { isActive: true, isAvailable: true, category: { isActive: true } },
    orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }],
    select: { id: true, name: true, imageUrl: true, price: true, trackInventory: true, stockQuantity: true, category: { select: { name: true } } },
  });
  sendOk(res, items.filter((i) => !i.trackInventory || i.stockQuantity > 0).map((i) => ({ id: i.id, name: i.name, imageUrl: i.imageUrl, price: i.price.toFixed(2), category: i.category.name, stock: i.trackInventory ? i.stockQuantity : null })));
});

officeRouter.post('/bookings/office-quote', requirePermission('booking:manage'), async (req, res) => {
  const body = officeQuoteSchema.parse(req.body);
  const user = body.customerPhone ? await db().user.findFirst({ where: { phone: body.customerPhone }, select: { id: true, name: true, phone: true, walletBalance: true, loyaltyPoints: true } }) : null;
  const p = await priceGroup({ ...body, stationIds: body.stationIds }, user?.id ?? null);
  const s = currentStaff();
  sendOk(res, {
    customer: user ? { id: user.id, name: user.name, phone: user.phone, walletBalance: user.walletBalance.toFixed(2) } : null,
    lines: p.quotes.map((q) => ({ stationId: q.stationId, stationName: q.stationName, consoleType: q.consoleType, startAt: q.startAt, endAt: q.endAt, subtotal: q.subtotal, membershipDiscount: q.membershipDiscount, couponDiscount: q.couponDiscount, total: q.total })),
    // Snacks priced from the menu (list price); gaming = everything else before the desk discount.
    food: p.quotes[0]!.food.map((f) => ({ menuItemId: f.menuItemId, name: f.name, unitPrice: f.unitPrice, quantity: f.quantity, lineTotal: f.lineTotal })),
    snacksAmount: p.quotes[0]!.foodSubtotal,
    gamingAmount: subtractMoney(p.gross, p.quotes[0]!.foodSubtotal),
    coupon: p.quotes[0]!.coupon,
    // The customer's game pass / membership hours: how many are left and how much of this booking they cover.
    membership: p.quotes[0]!.membership,
    gross: p.gross,
    discount: p.discount,
    total: p.total,
    advancePercent: p.quotes[0]!.advancePercent,
    advanceSuggested: percentOf(p.total, String(p.quotes[0]!.advancePercent)),
    staffDiscountLimitPercent: s.permissions.includes('pricing:manage') ? 100 : requireTenant().operations.staffDiscountLimitPercent,
  });
});

export interface OfficeBookingResult {
  id: string;
  bookingNumber: string;
  status: string;
  total: string;
  bookings: Array<{ id: string; bookingNumber: string; stationName: string; startAt: string; endAt: string; total: string; paid: string; outstanding: string; paymentStatus: string }>;
  collected: string;
  change: string;
  paymentError: string | null;
}

/**
 * Creates the booking(s). Everything that can be checked is checked before the first booking is written (price,
 * free slot, discount limit, cash drawer, references, overpayment). If a later station turns out to be taken at
 * the last moment, the bookings already made for the group are cancelled again (they carry no payment yet).
 */
export async function createOfficeBooking(body: OfficeBookingInput): Promise<OfficeBookingResult> {
  const actor = staffActor();
  const staff = currentStaff();
  if (body.payments.length && !staff.permissions.includes('pos:operate')) throw new AppError('FORBIDDEN', 'You do not have permission to collect payments', [{ path: 'payments', message: 'Not allowed' }]);
  if (body.discount && !staff.permissions.includes('pos:operate')) throw new AppError('FORBIDDEN', 'You do not have permission to give discounts', [{ path: 'discount', message: 'Not allowed' }]);
  const user = (await findOrRegisterCustomer(body.customerPhone, body.customerName, body.customerId))!;
  const stationIds = [body.stationId, ...body.extraStationIds];
  const lines = bookingLines(stationIds, body, body.extraWindows);
  const priced = await priceGroup({ ...body, stationIds }, user.id);
  if (body.payments.length) await validateTenders(body.payments, priced.total, { branchId: priced.quotes[0]!.branchId, userId: user.id });

  const created: Array<{ id: string; total: string }> = [];
  try {
    const sessions = 1 + body.extraWindows.length;
    const tag = [body.notes, stationIds.length > 1 ? `Group booking (${stationIds.length} stations)` : null, sessions > 1 ? `Multi-slot booking (${sessions} sessions)` : null].filter(Boolean).join(' · ');
    for (const [i, line] of lines.entries()) {
      const r = await reserveBooking(
        {
          stationId: line.stationId, date: body.date, startMinute: line.startMinute, durationMinutes: line.durationMinutes, players: body.players,
          couponCode: i === 0 ? body.couponCode : undefined, redeemPoints: 0, useMembershipHours: i === 0 && body.useMembershipHours, food: i === 0 ? body.food : [],
          ...(tag ? { notes: tag } : {}),
        },
        { userId: user.id, actor, source: 'ADMIN', confirmImmediately: true, customerName: body.customerName ?? user.name },
      );
      created.push({ id: r.bookingId, total: r.quote.total });
    }
  } catch (err) {
    for (const c of created) await cancelBooking(c.id, actor, { reason: 'Group booking could not be completed', refundAmount: '0.00' }).catch((e: unknown) => logger.warn({ err: (e as Error).message }, 'group rollback failed'));
    throw err;
  }

  let collected = '0.00';
  let change = '0.00';
  let paymentError: string | null = null;
  try {
    if (body.discount && compareMoney(priced.discount, '0.00') > 0) {
      const shares = splitDiscount(priced.discount, created.map((c) => c.total));
      for (const [i, c] of created.entries()) {
        if (compareMoney(shares[i]!, '0.00') > 0) await applyDiscount({ bookingId: c.id }, { type: 'AMOUNT', value: shares[i]!, reason: body.discount.reason }, actor);
      }
    }
    if (body.payments.length) {
      const fresh = await db().booking.findMany({ where: { id: { in: created.map((c) => c.id) } }, select: { id: true, total: true, amountPaid: true, amountRefunded: true } });
      const dues = created.map((c) => bookingMoney(fresh.find((f) => f.id === c.id)!).outstanding);
      const parts = allocateTenders(dues, body.payments);
      for (const [i, c] of created.entries()) {
        if (!parts[i]!.length) continue;
        const r = await collectPayments({ bookingId: c.id }, parts[i]!, actor);
        collected = addMoney(collected, r.collected);
        change = addMoney(change, r.change);
      }
    }
  } catch (err) {
    // The bookings stand (confirmed, unpaid or partly paid); the desk sees what failed and collects again.
    paymentError = err instanceof AppError ? err.message : 'Payment could not be recorded';
    logger.warn({ err: (err as Error).message }, 'office booking payment failed');
  }

  const rows = await db().booking.findMany({
    where: { id: { in: created.map((c) => c.id) } },
    select: { id: true, bookingNumber: true, status: true, total: true, amountPaid: true, amountRefunded: true, startAt: true, endAt: true, station: { select: { name: true } } },
  });
  const ordered = created.map((c) => rows.find((r) => r.id === c.id)!);
  await audit({
    action: 'booking.office_created',
    entityType: 'booking',
    entityId: ordered[0]!.id,
    after: { bookings: ordered.map((b) => b.bookingNumber), customerId: user.id, total: priced.total, discount: priced.discount, collected, paymentError },
  });
  for (const b of ordered) await emitBooking(b.id);
  const first = ordered[0]!;
  return {
    id: first.id,
    bookingNumber: first.bookingNumber,
    status: first.status,
    total: addMoney('0.00', ...ordered.map((b) => b.total.toFixed(2))),
    bookings: ordered.map((b) => ({ id: b.id, bookingNumber: b.bookingNumber, stationName: b.station.name, startAt: b.startAt.toISOString(), endAt: b.endAt.toISOString(), total: b.total.toFixed(2), ...pick(bookingMoney(b)), paymentStatus: bookingPaymentStatus(b) })),
    collected,
    change,
    paymentError,
  };
}
const pick = (m: { paid: string; outstanding: string }) => ({ paid: m.paid, outstanding: m.outstanding });

/** POST /bookings (staff booking). Same URL and fields as before, plus groups, discount and payment. */
export async function officeBookingHandler(req: import('express').Request, res: import('express').Response) {
  const body = officeBookingSchema.parse(req.body);
  const key = idempotencyKeyOf(req, false);
  const r = await idempotent(`office-booking:${currentStaff().staffId}`, key, body, async () => ({ status: 201, data: await createOfficeBooking(body) }));
  sendOk(res, r.data, undefined, 201);
}

/* ------------------------------------------------------------------ receipt ---------------------------------------- */

const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', WALLET: 'Wallet', ONLINE: 'Online' };

export async function renderBookingReceipt(bookingId: string): Promise<{ pdf: Buffer; number: string }> {
  const b = await db().booking.findFirst({
    where: { id: bookingId },
    include: {
      station: { select: { name: true } },
      branch: { select: { name: true, addressLine1: true, city: true, phone: true } },
      payments: { where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, orderBy: { capturedAt: 'asc' } },
      refunds: { where: { status: { in: ['PROCESSED', 'PENDING'] } }, orderBy: { createdAt: 'asc' } },
    },
  });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  await assertBranchAccess(b.branchId);
  const tenant = requireTenant();
  const staffIds = [...new Set(b.payments.map((p) => p.receivedById).filter((x): x is string => Boolean(x)))];
  const staff = staffIds.length ? await db().staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, user: { select: { name: true } } } }) : [];
  const fmt = (d: Date) => new Intl.DateTimeFormat('en-IN', { timeZone: tenant.timezone, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
  const money = bookingMoney(b);
  const status = bookingPaymentStatus({ ...b, pendingRefunds: b.refunds.filter((r) => r.status === 'PENDING').length });

  const pdf = await new Promise<Buffer>((resolve, reject) => {
    const height = 330 + b.payments.length * 26 + b.refunds.length * 14;
    const doc = new PDFDocument({ size: [226, height], margin: 12, info: { Title: `Receipt ${b.bookingNumber}`, Author: tenant.name } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const row = (l: string, r: string, bold = false) => {
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).text(l, 12, y, { width: 130 });
      const yl = doc.y;
      doc.text(r, 142, y, { width: 72, align: 'right' });
      doc.y = Math.max(yl, doc.y);
    };
    doc.font('Helvetica-Bold').fontSize(10).text(tenant.name, { align: 'center' });
    doc.font('Helvetica').fontSize(7).text([b.branch.name, b.branch.addressLine1, b.branch.city].filter(Boolean).join(', '), { align: 'center' });
    if (b.branch.phone) doc.text(b.branch.phone, { align: 'center' });
    doc.moveDown(0.5).font('Helvetica-Bold').fontSize(8.5).text('BOOKING RECEIPT', { align: 'center' });
    doc.font('Helvetica').fontSize(7).text(`Printed ${fmt(new Date())}`, { align: 'center' }).moveDown(0.6);
    row('Booking', b.bookingNumber, true);
    row('Customer', `${b.customerName ?? '—'}`);
    row('Phone', b.customerPhone ?? '—');
    row('Station', b.station.name);
    row('Slot', `${fmt(b.startAt)} (${b.durationMinutes} min)`);
    row('Status', b.status.replace('_', ' ').toLowerCase());
    doc.moveDown(0.4);
    row('Subtotal', rupees(b.subtotal.toFixed(2)));
    if (compareMoney(b.discountTotal.toFixed(2), '0.00') > 0) row('Discount', `-${rupees(b.discountTotal.toFixed(2))}`);
    row('Total', rupees(money.total), true);
    doc.moveDown(0.4).font('Helvetica-Bold').fontSize(7.5).text('Payments');
    if (!b.payments.length) doc.font('Helvetica').fontSize(7).text('No payment recorded yet');
    for (const p of b.payments) {
      const ref = (p.metadata as { reference?: string } | null)?.reference ?? p.providerPaymentId;
      const by = staff.find((s) => s.id === p.receivedById)?.user.name;
      row(`${METHOD_LABEL[p.method] ?? p.method}${ref ? ` · ${ref}` : ''}`, rupees(p.amount.toFixed(2)));
      doc.font('Helvetica').fontSize(6.5).fillColor('#555').text(`${p.capturedAt ? fmt(p.capturedAt) : ''}${by ? ` · by ${by}` : ''}`, 12).fillColor('#000');
    }
    for (const r of b.refunds) row(`Refund${r.status === 'PENDING' ? ' (pending)' : ''}`, `-${rupees(r.amount.toFixed(2))}`);
    doc.moveDown(0.4);
    row('Paid', rupees(money.paid), true);
    row('Balance due', rupees(money.outstanding), true);
    row('Payment status', status.replace('_', ' ').toLowerCase());
    doc.moveDown(0.8).font('Helvetica').fontSize(6.5).text('This is a payment receipt, not a tax invoice.', { align: 'center' });
    doc.end();
  });
  await audit({ action: 'booking.receipt_printed', entityType: 'booking', entityId: b.id });
  return { pdf, number: b.bookingNumber };
}

officeRouter.get('/bookings/:id/receipt', requirePermission('booking:view'), async (req, res) => {
  const { pdf, number } = await renderBookingReceipt(idParam(req));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="receipt-${number}.pdf"`);
  res.send(pdf);
});

/* ------------------------------------------------------------------ pending collection ------------------------------ */

const outstandingQuery = z.object({
  branchId: z.string().regex(/^c[a-z0-9]{20,29}$/).optional(),
  source: z.enum(['ONLINE', 'ADMIN', 'POS']).optional(),
  q: z.string().trim().max(80).optional(),
  when: z.enum(['all', 'today', 'upcoming', 'past']).default('all'),
});

/** Bookings that still owe money (confirmed onwards): online bookings not yet paid, advances with a balance, etc. */
officeRouter.get('/payments/outstanding', requirePermission('booking:view'), async (req, res) => {
  const q = outstandingQuery.parse(req.query);
  const ids = await accessibleBranchIds();
  if (q.branchId && !ids.includes(q.branchId)) throw new AppError('NOT_FOUND', 'Branch not found');
  const tz = requireTenant().timezone;
  const now = new Date();
  const today = zonedDayRange(localIsoDate(now, tz), tz);
  const when = q.when === 'today' ? { startAt: { gte: today.start, lt: today.end } } : q.when === 'upcoming' ? { startAt: { gte: now } } : q.when === 'past' ? { startAt: { lt: now } } : {};
  const rows = await db().booking.findMany({
    where: {
      branchId: q.branchId ?? { in: ids },
      status: { in: [...ACTIVE_FOR_COLLECTION] },
      total: { gt: 0 },
      ...(q.source ? { source: q.source } : {}),
      ...when,
      ...(q.q ? { OR: [{ bookingNumber: { contains: q.q } }, { customerPhone: { contains: q.q } }, { customerName: { contains: q.q } }] } : {}),
    },
    orderBy: { startAt: 'asc' },
    take: 500,
    select: { id: true, bookingNumber: true, status: true, source: true, startAt: true, endAt: true, total: true, amountPaid: true, amountRefunded: true, customerName: true, customerPhone: true, userId: true, branchId: true, station: { select: { name: true } } },
  });
  const due = rows
    .map((b) => ({ ...b, money: bookingMoney(b) }))
    .filter((b) => compareMoney(b.money.outstanding, '0.00') > 0)
    .map((b) => ({
      id: b.id, bookingNumber: b.bookingNumber, status: b.status, source: b.source, startAt: b.startAt, endAt: b.endAt, customerName: b.customerName, customerPhone: b.customerPhone, userId: b.userId, branchId: b.branchId, station: b.station.name,
      total: b.money.total, paid: b.money.paid, outstanding: b.money.outstanding, paymentStatus: bookingPaymentStatus(b),
    }));
  sendOk(res, { rows: due, count: due.length, outstanding: addMoney('0.00', ...due.map((d) => d.outstanding)) });
});

/* ------------------------------------------------------------------ refunds register -------------------------------- */

const refundQuery = z.object({
  status: z.enum(['PENDING', 'PROCESSED', 'FAILED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
});

officeRouter.get('/refunds', requirePermission('finance:view'), async (req, res) => {
  const q = refundQuery.parse(req.query);
  const where = q.status ? { status: q.status } : {};
  const [rows, total] = await Promise.all([
    db().refund.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * 25,
      take: 25,
      include: { payment: { select: { id: true, method: true, provider: true, amount: true, booking: { select: { id: true, bookingNumber: true, customerName: true } } } } },
    }),
    db().refund.count({ where }),
  ]);
  const staffIds = [...new Set(rows.map((r) => r.initiatedById).filter((x): x is string => Boolean(x)))];
  const staff = staffIds.length ? await db().staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, user: { select: { name: true } } } }) : [];
  sendOk(res, rows.map((r) => ({ ...(plain(r) as object), initiatedBy: staff.find((s) => s.id === r.initiatedById)?.user.name ?? null })), { page: q.page, pageSize: 25, total });
});

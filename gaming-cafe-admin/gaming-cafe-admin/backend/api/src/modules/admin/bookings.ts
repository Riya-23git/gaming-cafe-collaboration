import { Router } from 'express';
import { bookingMoney, bookingPaymentStatus, compareMoney, fromPaise, subtractMoney, toPaise, zonedDayRange, type BookingPaymentStatus } from '@gcs/shared';
import {
  adminBookingListSchema,
  adminCancelSchema,
  adminRefundSchema,
  bookingExtendSchema,
  couponSchema,
  isoDate,
  loyaltyAdjustSchema,
  walletAdjustSchema,
  type CouponInput,
} from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { basePrisma } from '../../lib/prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { idempotencyKeyOf } from '../../http/middleware/idempotency.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { cancelBooking, cancellationPreview, confirmWithoutPayment, extendBooking, markNoShow } from '../booking/engine.js';
import { pointsLedger } from '../booking/state.js';
import { balanceDue, refundPayment, retryRefund, syncProviderPayment } from '../payments/engine.js';
import { razorpay, requireRazorpay } from '../payments/razorpay.js';
import { crudRouter, idParam, plain } from './crud.js';
import { officeBookingHandler } from './office.js';

/** Cafe Admin: bookings, payments, refunds, coupons, settlement and wallet/points adjustments. */
export const adminBookingsRouter: Router = Router();
const db = () => tenantDb();
const staffActor = () => ({ type: 'STAFF' as const, id: currentStaff().staffId });

// ---------------------------------------------------------------- Bookings
/**
 * Payment status is derived from the ledger totals (see @gcs/shared bookingPaymentStatus); as a filter it is
 * expressed on the same columns so it pages in the database.
 */
function paymentStatusWhere(s: BookingPaymentStatus | undefined): Prisma.BookingWhereInput {
  if (!s) return {};
  const f = basePrisma().booking.fields;
  const noPending = { refunds: { none: { status: 'PENDING' as const } } };
  switch (s) {
    case 'REFUND_PENDING':
      return { refunds: { some: { status: 'PENDING' } } };
    case 'UNPAID':
      return { ...noPending, amountPaid: 0, amountRefunded: 0, total: { gt: 0 } };
    case 'PARTIALLY_PAID':
      return { ...noPending, amountRefunded: 0, amountPaid: { gt: 0, lt: f.total } };
    case 'PAID':
      return { ...noPending, amountRefunded: 0, OR: [{ amountPaid: { gte: f.total, gt: 0 } }, { total: { lte: 0 } }] };
    case 'REFUNDED':
      return { ...noPending, amountRefunded: { gt: 0, gte: f.amountPaid } };
    case 'PARTIALLY_REFUNDED':
      return { ...noPending, amountRefunded: { gt: 0, lt: f.amountPaid } };
  }
}

adminBookingsRouter.get('/bookings', requirePermission('booking:view'), async (req, res) => {
  const q = adminBookingListSchema.parse(req.query);
  const tz = requireTenant().timezone;
  const from = q.from ? zonedDayRange(q.from, tz).start : undefined;
  const to = q.to ? zonedDayRange(q.to, tz).end : undefined;
  const where: Prisma.BookingWhereInput = {
    AND: [
      {
        ...(q.status ? { status: q.status } : {}),
        ...(q.branchId ? { branchId: q.branchId } : {}),
        ...(q.stationId ? { stationId: q.stationId } : {}),
        ...(q.source ? { source: q.source } : {}),
        ...(from || to ? { startAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
        ...(q.q ? { OR: [{ bookingNumber: { contains: q.q } }, { customerPhone: { contains: q.q } }, { customerName: { contains: q.q } }] } : {}),
      },
      paymentStatusWhere(q.paymentStatus),
    ],
  };
  const [rows, total] = await Promise.all([
    db().booking.findMany({
      where,
      orderBy: { startAt: from ? 'asc' : 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: {
        id: true, bookingNumber: true, status: true, source: true, startAt: true, endAt: true, durationMinutes: true, players: true, total: true, amountPaid: true, amountRefunded: true, customerName: true, customerPhone: true, holdExpiresAt: true, createdAt: true,
        station: { select: { name: true, code: true } }, branch: { select: { name: true } },
        _count: { select: { refunds: { where: { status: 'PENDING' } } } },
      },
    }),
    db().booking.count({ where }),
  ]);
  sendOk(
    res,
    rows.map(({ _count, ...b }) => ({ ...(plain(b) as object), balanceDue: balanceDue(b), outstanding: bookingMoney(b).outstanding, paymentStatus: bookingPaymentStatus({ ...b, pendingRefunds: _count.refunds }) })),
    { page: q.page, pageSize: q.pageSize, total },
  );
});

adminBookingsRouter.get('/bookings/:id', requirePermission('booking:view'), async (req, res) => {
  const b = await db().booking.findFirst({
    where: { id: idParam(req) },
    include: {
      station: { select: { id: true, name: true, code: true, consoleType: true } },
      branch: { select: { name: true } },
      user: { select: { id: true, name: true, phone: true, walletBalance: true, loyaltyPoints: true } },
      coupon: { select: { code: true } },
      bookingStatusHistories: { orderBy: { createdAt: 'asc' } },
      payments: { orderBy: { createdAt: 'asc' }, include: { paymentAttempts: { orderBy: { attemptNo: 'asc' } } } },
      refunds: { orderBy: { createdAt: 'asc' } },
      orders: { include: { orderItems: { select: { nameSnapshot: true, quantity: true, lineTotal: true } } } },
    },
  });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  const { qrToken: _qr, ...rest } = b;
  // Who collected each payment and who initiated each refund (staff names for the payment history).
  const staffIds = [...new Set([...b.payments.map((p) => p.receivedById), ...b.refunds.map((r) => r.initiatedById)].filter((x): x is string => Boolean(x)))];
  const staff = staffIds.length ? await db().staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, user: { select: { name: true } } } }) : [];
  const nameOf = (id: string | null) => (id ? (staff.find((s) => s.id === id)?.user.name ?? null) : null);
  sendOk(res, {
    ...(plain(rest) as object),
    payments: b.payments.map((p) => ({ ...(plain(p) as object), reference: (p.metadata as { reference?: string } | null)?.reference ?? null, receivedByName: nameOf(p.receivedById) })),
    refunds: b.refunds.map((r) => ({ ...(plain(r) as object), initiatedByName: nameOf(r.initiatedById) })),
    balanceDue: balanceDue(b),
    outstanding: bookingMoney(b).outstanding,
    paymentStatus: bookingPaymentStatus({ ...b, pendingRefunds: b.refunds.filter((r) => r.status === 'PENDING').length }),
    refundable: subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2)),
    customerCancellation: cancellationPreview(b),
  });
});

/**
 * Staff booking for a walk-in or phone customer: confirmed straight away. Optionally several stations for the
 * same slot, a discount, and payment taken now (full or advance); otherwise it is collected later.
 */
adminBookingsRouter.post('/bookings', requirePermission('booking:manage'), officeBookingHandler);

adminBookingsRouter.post('/bookings/:id/confirm', requirePermission('booking:manage'), async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300).default('Confirmed by staff; payment at the cafe') }).parse(req.body ?? {});
  await confirmWithoutPayment(idParam(req), staffActor(), reason);
  sendOk(res, { status: 'CONFIRMED' });
});

adminBookingsRouter.post('/bookings/:id/cancel', requirePermission('booking:manage'), async (req, res) => {
  const body = adminCancelSchema.parse(req.body);
  if (compareMoney(body.refundAmount, '0.00') > 0 && !currentStaff().permissions.includes('booking:refund')) throw new AppError('FORBIDDEN', 'You do not have permission to issue refunds');
  sendOk(res, await cancelBooking(idParam(req), staffActor(), { reason: body.reason, refundAmount: body.refundAmount, refundTo: body.refundTo }));
});

adminBookingsRouter.post('/bookings/:id/extend', requirePermission('booking:manage'), async (req, res) => {
  const body = bookingExtendSchema.parse(req.body);
  sendOk(res, await extendBooking(idParam(req), body.minutes, staffActor(), { preview: body.preview }));
});

adminBookingsRouter.post('/bookings/:id/no-show', requirePermission('booking:manage'), async (req, res) => {
  await markNoShow(idParam(req), staffActor());
  sendOk(res, { status: 'NO_SHOW' });
});

// ---------------------------------------------------------------- Payments & refunds
const paymentList = z.object({
  status: z.enum(['CREATED', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED']).optional(),
  provider: z.enum(['RAZORPAY', 'MANUAL', 'WALLET']).optional(),
  method: z.enum(['CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE', 'BANK_TRANSFER']).optional(),
  receivedById: z.string().regex(/^c[a-z0-9]{20,29}$/).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
adminBookingsRouter.get('/payments', requirePermission('finance:view'), async (req, res) => {
  const q = paymentList.parse(req.query);
  const tz = requireTenant().timezone;
  const from = q.from ? zonedDayRange(q.from, tz).start : undefined;
  const to = q.to ? zonedDayRange(q.to, tz).end : undefined;
  const where: Prisma.PaymentWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.provider ? { provider: q.provider } : {}),
    ...(q.method ? { method: q.method } : {}),
    ...(q.receivedById ? { receivedById: q.receivedById } : {}),
    ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
    ...(q.q
      ? { OR: [{ providerPaymentId: { contains: q.q } }, { providerOrderId: { contains: q.q } }, { booking: { bookingNumber: { contains: q.q } } }, { booking: { customerPhone: { contains: q.q } } }, { metadata: { path: '$.reference', string_contains: q.q.toUpperCase() } }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    db().payment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * 25, take: 25, include: { booking: { select: { id: true, bookingNumber: true, source: true, customerName: true } }, order: { select: { id: true, orderNumber: true } }, user: { select: { name: true, phone: true } }, refunds: { select: { id: true, amount: true, status: true, failureReason: true, createdAt: true } } } }),
    db().payment.count({ where }),
  ]);
  const staffIds = [...new Set(rows.map((p) => p.receivedById).filter((x): x is string => Boolean(x)))];
  const staff = staffIds.length ? await db().staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, user: { select: { name: true } } } }) : [];
  // Membership payments name their plan, so a game pass sale shows as a game pass (not as a membership).
  const planIdOf = (p: (typeof rows)[number]) => (p.purpose === 'MEMBERSHIP' ? (p.metadata as { planId?: string } | null)?.planId ?? null : null);
  const planIds = [...new Set(rows.map(planIdOf).filter((x): x is string => Boolean(x)))];
  const plans = planIds.length ? await db().membershipPlan.findMany({ where: { id: { in: planIds } }, select: { id: true, name: true, isGamePass: true } }) : [];
  sendOk(
    res,
    rows.map((p) => {
      const plan = plans.find((x) => x.id === planIdOf(p));
      return { ...(plain(p) as object), reference: (p.metadata as { reference?: string } | null)?.reference ?? null, receivedByName: staff.find((s) => s.id === p.receivedById)?.user.name ?? null, plan: plan ? { name: plan.name, isGamePass: plan.isGamePass } : null };
    }),
    { page: q.page, pageSize: 25, total },
  );
});

adminBookingsRouter.post('/refunds', requirePermission('booking:refund'), async (req, res) => {
  const body = adminRefundSchema.parse(req.body);
  const key = idempotencyKeyOf(req, true)!;
  sendOk(res, await refundPayment(body.paymentId, body.amount, body.reason, body.refundTo, staffActor(), `staff-${key}`), undefined, 201);
});

adminBookingsRouter.post('/refunds/:id/retry', requirePermission('booking:refund'), async (req, res) => {
  sendOk(res, await retryRefund(idParam(req)));
});

/** Pull the latest state of a payment from Razorpay (e.g. a customer says they paid). */
adminBookingsRouter.post('/payments/:id/sync', requirePermission('finance:view'), async (req, res) => {
  const p = await db().payment.findFirst({ where: { id: idParam(req), provider: 'RAZORPAY' } });
  if (!p?.providerOrderId) throw new AppError('NOT_FOUND', 'Online payment not found');
  const { items } = await razorpay.orderPayments(await requireRazorpay(), p.providerOrderId);
  const best = items.find((i) => i.status === 'captured') ?? items.find((i) => i.status === 'authorized') ?? items[0];
  if (!best) {
    sendOk(res, { status: p.status, detail: 'No payment attempts at Razorpay yet' });
    return;
  }
  sendOk(res, await syncProviderPayment(p.id, best, staffActor()));
});

const rangeQuery = z.object({ from: isoDate, to: isoDate });
function range(q: { from: string; to: string }) {
  const tz = requireTenant().timezone;
  const from = zonedDayRange(q.from, tz).start;
  const to = zonedDayRange(q.to, tz).end;
  if (to <= from || to.getTime() - from.getTime() > 93 * 86_400_000) throw new AppError('VALIDATION_FAILED', 'Choose a range of up to 3 months');
  return { from, to };
}

/** Settlement summary: what was collected and refunded, by method, for a date range (tenant timezone). */
adminBookingsRouter.get('/payments/summary', requirePermission('finance:view'), async (req, res) => {
  const { from, to } = range(rangeQuery.parse(req.query));
  const [captured, refunds] = await Promise.all([
    db().payment.findMany({ where: { capturedAt: { gte: from, lt: to }, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, select: { provider: true, method: true, purpose: true, amount: true } }),
    db().refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: from, lt: to } }, select: { amount: true, payment: { select: { provider: true } } } }),
  ]);
  const byProvider: Record<string, { count: number; amount: bigint }> = {};
  const byMethod: Record<string, { count: number; amount: bigint }> = {};
  for (const p of captured) {
    for (const [bucket, k] of [[byProvider, p.provider], [byMethod, p.method]] as const) {
      bucket[k] ??= { count: 0, amount: 0n };
      bucket[k].count += 1;
      bucket[k].amount += toPaise(p.amount.toFixed(2));
    }
  }
  const refunded = refunds.reduce((s, r) => s + toPaise(r.amount.toFixed(2)), 0n);
  const gross = Object.values(byProvider).reduce((s, v) => s + v.amount, 0n);
  sendOk(res, {
    from: from.toISOString(),
    to: to.toISOString(),
    gross: fromPaise(gross),
    refunded: fromPaise(refunded),
    net: fromPaise(gross - refunded),
    byProvider: Object.entries(byProvider).map(([provider, v]) => ({ provider, count: v.count, amount: fromPaise(v.amount) })),
    byMethod: Object.entries(byMethod).map(([method, v]) => ({ method, count: v.count, amount: fromPaise(v.amount) })),
    walletTopups: fromPaise(captured.filter((p) => p.purpose === 'WALLET_TOPUP').reduce((s, p) => s + toPaise(p.amount.toFixed(2)), 0n)),
  });
});

/**
 * Reconciliation against Razorpay for a date range: payments captured at Razorpay that are not captured here
 * are applied (recovery), and every mismatch is reported. Read-only for everything else.
 */
adminBookingsRouter.post('/payments/reconcile', requirePermission('finance:view'), async (req, res) => {
  const { from, to } = range(rangeQuery.parse(req.body));
  const creds = await requireRazorpay();
  const remote = [];
  for (let skip = 0; skip < 5000; skip += 100) {
    const page = await razorpay.listPayments(creds, Math.floor(from.getTime() / 1000), Math.floor(to.getTime() / 1000), skip);
    remote.push(...page.items);
    if (page.items.length < 100) break;
  }
  const local = await db().payment.findMany({ where: { provider: 'RAZORPAY', createdAt: { gte: new Date(from.getTime() - 86_400_000), lt: new Date(to.getTime() + 86_400_000) } } });
  const byOrder = new Map(local.map((p) => [p.providerOrderId, p]));
  const report = { matched: 0, recovered: [] as string[], missingLocally: [] as string[], amountMismatch: [] as string[], notCapturedAtRazorpay: [] as string[] };
  for (const r of remote.filter((x) => x.status === 'captured' || x.status === 'refunded')) {
    const p = r.order_id ? byOrder.get(r.order_id) : undefined;
    if (!p) {
      report.missingLocally.push(r.id);
      continue;
    }
    if (BigInt(r.amount) !== toPaise(p.amount.toFixed(2))) {
      report.amountMismatch.push(r.id);
      continue;
    }
    if (p.status === 'CAPTURED' || p.status === 'PARTIALLY_REFUNDED' || p.status === 'REFUNDED') report.matched += 1;
    else {
      await syncProviderPayment(p.id, r, staffActor());
      report.recovered.push(r.id);
    }
  }
  const capturedRemote = new Set(remote.filter((x) => x.status === 'captured' || x.status === 'refunded').map((x) => x.id));
  for (const p of local) if (p.status === 'CAPTURED' && p.capturedAt && p.capturedAt >= from && p.capturedAt < to && p.providerPaymentId && !capturedRemote.has(p.providerPaymentId)) report.notCapturedAtRazorpay.push(p.id);
  await audit({ action: 'payments.reconciled', entityType: 'payment', after: { from: from.toISOString(), to: to.toISOString(), ...report, remote: remote.length } });
  sendOk(res, { ...report, checked: remote.length });
});

// ---------------------------------------------------------------- Coupons
adminBookingsRouter.use(
  crudRouter<CouponInput>({
    path: '/coupons',
    delegate: 'coupon',
    entity: 'coupon',
    view: 'pricing:manage',
    manage: 'pricing:manage',
    schema: couponSchema,
    searchFields: ['code', 'description'],
    archive: true,
    decimals: { value: 2 },
    beforeWrite: async (i, id) => {
      const clash = await db().coupon.findFirst({ where: { code: i.code, ...(id ? { NOT: { id } } : {}) } });
      if (clash) throw new AppError('CONFLICT', 'A coupon with this code already exists', [{ path: 'code', message: 'Already used' }]);
    },
    toData: (i) => ({
      ...i,
      description: i.description ?? null,
      maxDiscount: i.maxDiscount ?? null,
      minOrderAmount: i.minOrderAmount ?? null,
      validFrom: i.validFrom ? new Date(i.validFrom) : null,
      validTo: i.validTo ? new Date(i.validTo) : null,
      usageLimit: i.usageLimit ?? null,
      perUserLimit: i.perUserLimit ?? null,
    }),
  }),
);

// ---------------------------------------------------------------- Customer wallet & points (staff adjustments)
adminBookingsRouter.post('/customers/:id/wallet', requirePermission('booking:refund'), async (req, res) => {
  const body = walletAdjustSchema.parse(req.body);
  const userId = idParam(req);
  const key = idempotencyKeyOf(req, true)!;
  const delta = body.direction === 'CREDIT' ? body.amount : `-${body.amount}`;
  const result = await db().$transaction(async (tx) => {
    if (await tx.walletTransaction.findFirst({ where: { idempotencyKey: `adjust-${key}` } })) throw new AppError('CONFLICT', 'This adjustment was already applied');
    const applied = await tx.user.updateMany({ where: { id: userId, ...(body.direction === 'DEBIT' ? { walletBalance: { gte: body.amount } } : {}) }, data: { walletBalance: { increment: delta } } });
    if (!applied.count) throw new AppError(body.direction === 'DEBIT' ? 'CONFLICT' : 'NOT_FOUND', body.direction === 'DEBIT' ? 'Wallet balance is too low' : 'Customer not found');
    const u = await tx.user.findFirstOrThrow({ where: { id: userId }, select: { walletBalance: true } });
    await tx.walletTransaction.create({ data: { tenantId: requireTenantId(), userId, type: 'ADJUST', amount: delta, balanceAfter: u.walletBalance, reason: body.reason, idempotencyKey: `adjust-${key}`, actorId: currentStaff().staffId } });
    return u.walletBalance.toFixed(2);
  });
  await audit({ action: 'customer.wallet_adjusted', entityType: 'user', entityId: userId, after: { direction: body.direction, amount: body.amount, reason: body.reason, balance: result } });
  sendOk(res, { walletBalance: result });
});

adminBookingsRouter.post('/customers/:id/points', requirePermission('customer:manage'), async (req, res) => {
  const body = loyaltyAdjustSchema.parse(req.body);
  const userId = idParam(req);
  const ok = await db().$transaction((tx) => pointsLedger(tx, userId, body.points, 'ADJUST', null, body.reason, currentStaff().staffId));
  if (!ok) throw new AppError('CONFLICT', 'The customer does not have that many points');
  const u = await db().user.findFirstOrThrow({ where: { id: userId }, select: { loyaltyPoints: true } });
  await audit({ action: 'customer.points_adjusted', entityType: 'user', entityId: userId, after: { points: body.points, reason: body.reason, balance: u.loyaltyPoints } });
  sendOk(res, { loyaltyPoints: u.loyaltyPoints });
});

/** Ledgers for the customer detail screen. */
adminBookingsRouter.get('/customers/:id/ledger', requirePermission('customer:view'), async (req, res) => {
  const userId = idParam(req);
  if (!(await db().user.findFirst({ where: { id: userId }, select: { id: true } }))) throw new AppError('NOT_FOUND', 'Customer not found');
  const [wallet, points, bookings] = await Promise.all([
    db().walletTransaction.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 30 }),
    db().loyaltyTransaction.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 30 }),
    db().booking.findMany({ where: { userId }, orderBy: { startAt: 'desc' }, take: 20, select: { id: true, bookingNumber: true, status: true, startAt: true, total: true, station: { select: { name: true } } } }),
  ]);
  sendOk(res, { wallet: plain(wallet), points: plain(points), bookings: plain(bookings) });
});

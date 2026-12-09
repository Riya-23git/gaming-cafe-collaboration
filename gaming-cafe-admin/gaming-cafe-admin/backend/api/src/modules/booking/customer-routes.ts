import { Router } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { MAX_LOYALTY_REDEMPTION_PERCENT, remainingSeconds, subtractMoney } from '@gcs/shared';
import { addFoodSchema, bookingBatchCreateSchema, bookingCancelSchema, bookingCreateSchema, bookingExtendSchema, bookingPaySchema, bookingQuoteSchema, cuidId, paymentVerifySchema, walletTopupSchema } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { idempotencyKeyOf, idempotent } from '../../http/middleware/idempotency.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { plain } from '../admin/crud.js';
import { currentCustomer } from '../auth/middleware.js';
import { balanceDue, startBookingPayment, startWalletTopup, verifyCheckout } from '../payments/engine.js';
import { razorpayCredentials } from '../payments/razorpay.js';
import { cancelBooking, cancellationPreview, extendBooking, MAX_OPEN_HOLDS_PER_CUSTOMER, reserveBooking } from './engine.js';
import { buildQuote } from './quote.js';
import { addFoodToBooking } from '../ops/pos.js';
import { customerEndSession, customerLive, extensionOptions, markAlertSeen } from '../ops/live-sessions.js';
import { requestExtension } from '../ops/session-extensions.js';

/** Customer booking, checkout, wallet and loyalty endpoints (mounted under /api/v1/me; customer token). */
export const customerBookingRouter: Router = Router();
const db = () => tenantDb();
const idParam = (v: unknown) => cuidId.parse(v);
const me = () => currentCustomer().userId;
const actor = () => ({ type: 'CUSTOMER' as const, id: me() });
/** Money endpoints are limited per customer (many players share one cafe Wi-Fi IP). */
const byCustomer = () => `u:${me()}`;

customerBookingRouter.get('/checkout-options', async (_req, res) => {
  const t = requireTenant();
  const [creds, user] = await Promise.all([razorpayCredentials(), db().user.findFirstOrThrow({ where: { id: me() }, select: { walletBalance: true, loyaltyPoints: true } })]);
  sendOk(res, {
    online: creds ? { keyId: creds.keyId } : null,
    advancePercent: t.booking.advancePaymentPercent,
    holdMinutes: t.booking.holdMinutes,
    cancellation: { cutoffMinutes: t.booking.cancellationCutoffMinutes, refundPercent: t.booking.cancellationRefundPercent },
    extensions: { allowed: t.booking.allowExtensions, maxMinutes: t.booking.maxExtensionMinutes, stepMinutes: t.booking.slotIncrementMinutes },
    loyalty: { balance: user.loyaltyPoints, pointValue: t.loyalty.pointValue, pointsPer100: t.loyalty.pointsPer100, maxRedeemPercent: MAX_LOYALTY_REDEMPTION_PERCENT },
    wallet: { balance: user.walletBalance.toFixed(2) },
  });
});

customerBookingRouter.post('/bookings/quote', rateLimit({ name: 'quote', limit: 60, windowSeconds: 60, onRedisError: 'open', key: byCustomer }), async (req, res) => {
  sendOk(res, await buildQuote(db(), bookingQuoteSchema.parse(req.body), me()));
});

customerBookingRouter.post('/bookings', rateLimit({ name: 'reserve', limit: 10, windowSeconds: 300, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const body = bookingCreateSchema.parse(req.body);
  const r = await reserveBooking(body, { userId: me(), actor: actor(), source: 'ONLINE' });
  const b = await db().booking.findFirstOrThrow({ where: { id: r.bookingId }, select: { id: true, bookingNumber: true, status: true, holdExpiresAt: true, total: true, advanceRequired: true } });
  sendOk(res, { ...b, total: b.total.toFixed(2), advanceRequired: b.advanceRequired.toFixed(2), holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null }, undefined, 201);
});

/** 870 → "2:30 PM". */
const clock = (m: number) => { const h = Math.floor((m % 1440) / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/**
 * Several sessions on one setup in one go (e.g. 2–4 PM and 6–7 PM): every window is held as its own booking, all
 * or nothing. If a later window is taken at the last moment, the holds already made are released again and the
 * 409 names that time and the setups free for it. Coupon, points, membership hours and food go on the first one.
 */
customerBookingRouter.post('/bookings/batch', rateLimit({ name: 'reserve', limit: 10, windowSeconds: 300, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const body = bookingBatchCreateSchema.parse(req.body);
  const windows = [{ startMinute: body.startMinute, durationMinutes: body.durationMinutes }, ...body.extraWindows].sort((a, b) => a.startMinute - b.startMinute);
  const several = windows.length > 1;
  // One hold limit for the whole request: a customer with no other unpaid holds may take all its sessions at once.
  const open = await db().booking.count({ where: { userId: me(), status: { in: ['HELD', 'PENDING_PAYMENT'] }, holdExpiresAt: { gt: new Date() } } });
  if (open > 0 && open + windows.length > Math.max(MAX_OPEN_HOLDS_PER_CUSTOMER, windows.length)) throw new AppError('CONFLICT', 'You already have slots on hold. Pay for or cancel them first.');
  const created: string[] = [];
  try {
    for (const [i, w] of windows.entries()) {
      const first = i === 0;
      try {
        const r = await reserveBooking(
          {
            stationId: body.stationId, date: body.date, players: body.players, startMinute: w.startMinute, durationMinutes: w.durationMinutes,
            couponCode: first ? body.couponCode : undefined, redeemPoints: first ? body.redeemPoints : 0, useMembershipHours: first && body.useMembershipHours, food: first ? body.food : [],
            ...(body.notes || several ? { notes: [body.notes, several ? `Multi-slot booking (${windows.length} sessions)` : null].filter(Boolean).join(' · ') } : {}),
          },
          { userId: me(), actor: actor(), source: 'ONLINE', holdLimitChecked: true },
        );
        created.push(r.bookingId);
      } catch (err) {
        if (several && err instanceof AppError && err.code === 'CONFLICT') {
          throw new AppError('CONFLICT', `${clock(w.startMinute)} – ${clock(w.startMinute + w.durationMinutes)}: ${err.message}`, err.details);
        }
        throw err;
      }
    }
  } catch (err) {
    for (const id of created) await cancelBooking(id, actor(), { reason: 'Multi-slot booking could not be completed', userId: me() }).catch((e: unknown) => logger.warn({ err: (e as Error).message }, 'multi-slot rollback failed'));
    throw err;
  }
  const rows = await db().booking.findMany({ where: { id: { in: created } }, select: { id: true, bookingNumber: true, status: true, holdExpiresAt: true, total: true, advanceRequired: true, startAt: true, endAt: true } });
  const ordered = created.map((id) => rows.find((r) => r.id === id)!);
  sendOk(res, { bookings: ordered.map((b) => ({ ...b, total: b.total.toFixed(2), advanceRequired: b.advanceRequired.toFixed(2), holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null, startAt: b.startAt.toISOString(), endAt: b.endAt.toISOString() })) }, undefined, 201);
});

const listQuery = z.object({ scope: z.enum(['upcoming', 'past', 'all']).default('all'), page: z.coerce.number().int().min(1).default(1) });
customerBookingRouter.get('/bookings', async (req, res) => {
  const q = listQuery.parse(req.query);
  const now = new Date();
  const where = {
    userId: me(),
    ...(q.scope === 'upcoming' ? { status: { in: ['HELD' as const, 'PENDING_PAYMENT' as const, 'CONFIRMED' as const, 'CHECKED_IN' as const, 'IN_PROGRESS' as const] }, endAt: { gt: now } } : {}),
    ...(q.scope === 'past' ? { OR: [{ endAt: { lte: now } }, { status: { in: ['COMPLETED' as const, 'CANCELLED' as const, 'EXPIRED' as const, 'NO_SHOW' as const] } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db().booking.findMany({
      where,
      orderBy: { startAt: q.scope === 'upcoming' ? 'asc' : 'desc' },
      skip: (q.page - 1) * 20,
      take: 20,
      select: { id: true, bookingNumber: true, status: true, startAt: true, endAt: true, durationMinutes: true, players: true, total: true, amountPaid: true, amountRefunded: true, holdExpiresAt: true, station: { select: { name: true, consoleType: true } }, branch: { select: { name: true } } },
    }),
    db().booking.count({ where }),
  ]);
  sendOk(res, rows.map((b) => ({ ...(plain(b) as object), balanceDue: balanceDue(b) })), { page: q.page, pageSize: 20, total });
});

customerBookingRouter.get('/bookings/:id', async (req, res) => {
  const b = await db().booking.findFirst({
    where: { id: idParam(req.params.id), userId: me() },
    include: {
      station: { select: { id: true, name: true, code: true, consoleType: true, images: true } },
      branch: { select: { name: true, addressLine1: true, city: true, phone: true, whatsapp: true, googleMapsUrl: true } },
      payments: { orderBy: { createdAt: 'asc' }, select: { id: true, method: true, provider: true, status: true, amount: true, amountRefunded: true, capturedAt: true, createdAt: true, purpose: true } },
      refunds: { orderBy: { createdAt: 'asc' }, select: { id: true, amount: true, status: true, reason: true, createdAt: true, processedAt: true } },
      orders: { orderBy: { createdAt: 'asc' }, select: { orderNumber: true, status: true, source: true, total: true, createdAt: true, orderItems: { select: { nameSnapshot: true, quantity: true, lineTotal: true } } } },
      coupon: { select: { code: true } },
      gameSession: { select: { status: true, startedAt: true, scheduledEndAt: true, pausedAt: true, endedAt: true, overtimeMinutes: true, overtimeAmount: true } },
      taxInvoices: { where: { status: 'ISSUED' }, select: { invoiceNumber: true, accessToken: true, total: true, issuedAt: true } },
    },
  });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  const { qrToken, pricingSnapshot, notes: _notes, version: _v, gameSession, taxInvoices, ...rest } = b;
  // The check-in code is only shown for bookings that can actually be checked in.
  const showQr = b.status === 'CONFIRMED' || b.status === 'CHECKED_IN';
  const qrSvg = showQr ? await QRCode.toString(`GCS-BK:${qrToken}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) : null;
  const snap = pricingSnapshot as { session?: unknown; food?: unknown; extensions?: unknown; overtime?: unknown };
  const now = new Date();
  sendOk(res, {
    ...(plain(rest) as object),
    breakdown: { session: snap.session ?? null, food: snap.food ?? [], extensions: snap.extensions ?? [], overtime: snap.overtime ?? null },
    session: gameSession
      ? { ...(plain(gameSession) as object), serverTime: now.toISOString(), remainingSeconds: gameSession.status === 'ENDED' ? 0 : remainingSeconds(gameSession, now) }
      : null,
    invoices: taxInvoices.map((i) => ({ invoiceNumber: i.invoiceNumber, total: i.total.toFixed(2), issuedAt: i.issuedAt, url: `/api/v1/public/invoices/${i.accessToken}.pdf` })),
    canOrderFood: b.status === 'IN_PROGRESS',
    balanceDue: balanceDue(b),
    netPaid: subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2)),
    cancellation: cancellationPreview(b),
    qrSvg,
  });
});

/** Order food to the station during a running session; it is added to the bill and paid at the counter. */
customerBookingRouter.post('/bookings/:id/food', rateLimit({ name: 'session-food', limit: 15, windowSeconds: 600, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const id = idParam(req.params.id);
  const body = addFoodSchema.parse(req.body);
  const b = await db().booking.findFirst({ where: { id, userId: me() }, select: { status: true } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  if (b.status !== 'IN_PROGRESS') throw new AppError('CONFLICT', 'You can order to your station while your session is running');
  sendOk(res, await addFoodToBooking(id, body.food, body.note, { type: 'CUSTOMER', id: me() }, 'IN_SESSION'), undefined, 201);
});

customerBookingRouter.get('/bookings/:id/status', async (req, res) => {
  const b = await db().booking.findFirst({ where: { id: idParam(req.params.id), userId: me() }, select: { status: true, holdExpiresAt: true, amountPaid: true, total: true, amountRefunded: true } });
  if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, { status: b.status, holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null, balanceDue: balanceDue(b) });
});

customerBookingRouter.post('/bookings/:id/pay', rateLimit({ name: 'pay', limit: 20, windowSeconds: 300, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const id = idParam(req.params.id);
  const body = bookingPaySchema.parse(req.body);
  const r = await idempotent(`pay:${me()}:${id}`, idempotencyKeyOf(req, true), body, async () => ({ status: 200, data: await startBookingPayment(id, me(), body) }));
  sendOk(res, r.data, undefined, r.status);
});

customerBookingRouter.post('/payments/verify', rateLimit({ name: 'verify', limit: 30, windowSeconds: 300, onRedisError: 'open', key: byCustomer }), async (req, res) => {
  const body = paymentVerifySchema.parse(req.body);
  sendOk(res, await verifyCheckout(me(), { orderId: body.razorpay_order_id, paymentId: body.razorpay_payment_id, signature: body.razorpay_signature }));
});

customerBookingRouter.post('/bookings/:id/cancel', async (req, res) => {
  const body = bookingCancelSchema.parse(req.body ?? {});
  sendOk(res, await cancelBooking(idParam(req.params.id), actor(), { ...(body.reason ? { reason: body.reason } : {}), userId: me() }));
});

customerBookingRouter.post('/bookings/:id/extend', async (req, res) => {
  const body = bookingExtendSchema.parse(req.body);
  sendOk(res, await extendBooking(idParam(req.params.id), body.minutes, actor(), { userId: me(), preview: body.preview }));
});

/* ------------------------------------------------------------- live session ------------------------------------- */

/** The customer's session starting soon / running now (server time for the countdown) and unseen pop-ups. */
customerBookingRouter.get('/live-session', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await customerLive(me()));
});

customerBookingRouter.get('/sessions/:id/extension-options', async (req, res) => {
  sendOk(res, await extensionOptions(idParam(req.params.id), me()));
});

const extensionSchema = z.object({ minutes: z.number().int().min(15).max(480).refine((m) => m % 15 === 0, 'Use 15-minute steps') });
/** CONTINUE SESSION: books and bills the extra time; staff start it (customers never start sessions). */
customerBookingRouter.post('/sessions/:id/extensions', rateLimit({ name: 'session-extend', limit: 10, windowSeconds: 600, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const id = idParam(req.params.id);
  const body = extensionSchema.parse(req.body);
  const r = await idempotent(`extend:${me()}:${id}`, idempotencyKeyOf(req, false), body, async () => ({ status: 201, data: await requestExtension(id, body.minutes, actor(), { userId: me() }) }));
  sendOk(res, r.data, undefined, r.status);
});

/** END SESSION: allowed once the countdown is over; returns the completion summary. */
customerBookingRouter.post('/sessions/:id/end', async (req, res) => {
  sendOk(res, await customerEndSession(idParam(req.params.id), me()));
});

customerBookingRouter.post('/session-alerts/:id/seen', async (req, res) => {
  sendOk(res, await markAlertSeen(idParam(req.params.id), { userId: me() }));
});

customerBookingRouter.get('/wallet', async (_req, res) => {
  const [user, rows] = await Promise.all([
    db().user.findFirstOrThrow({ where: { id: me() }, select: { walletBalance: true } }),
    db().walletTransaction.findMany({ where: { userId: me() }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, type: true, amount: true, balanceAfter: true, reason: true, createdAt: true, booking: { select: { id: true, bookingNumber: true } } } }),
  ]);
  sendOk(res, { balance: user.walletBalance.toFixed(2), transactions: plain(rows), topupAvailable: Boolean(await razorpayCredentials()) });
});

customerBookingRouter.post('/wallet/topup', rateLimit({ name: 'topup', limit: 10, windowSeconds: 300, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const body = walletTopupSchema.parse(req.body);
  const r = await idempotent(`topup:${me()}`, idempotencyKeyOf(req, true), body, async () => ({ status: 200, data: await startWalletTopup(me(), body.amount) }));
  sendOk(res, r.data, undefined, r.status);
});

customerBookingRouter.get('/loyalty', async (_req, res) => {
  const t = requireTenant();
  const [user, rows] = await Promise.all([
    db().user.findFirstOrThrow({ where: { id: me() }, select: { loyaltyPoints: true } }),
    db().loyaltyTransaction.findMany({ where: { userId: me() }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, type: true, points: true, balanceAfter: true, reason: true, createdAt: true, booking: { select: { id: true, bookingNumber: true } } } }),
  ]);
  sendOk(res, { points: user.loyaltyPoints, pointValue: t.loyalty.pointValue, pointsPer100: t.loyalty.pointsPer100, maxRedeemPercent: MAX_LOYALTY_REDEMPTION_PERCENT, transactions: plain(rows) });
});

/** Account dashboard: real figures only. */
customerBookingRouter.get('/dashboard', async (_req, res) => {
  const now = new Date();
  const userId = me();
  const [upcoming, completed, user, membership, recent] = await Promise.all([
    db().booking.findFirst({ where: { userId, status: { in: ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'HELD', 'PENDING_PAYMENT'] }, endAt: { gt: now } }, orderBy: { startAt: 'asc' }, select: { id: true, bookingNumber: true, status: true, startAt: true, endAt: true, holdExpiresAt: true, station: { select: { name: true, consoleType: true } }, branch: { select: { name: true } } } }),
    db().booking.aggregate({ where: { userId, status: 'COMPLETED' }, _sum: { durationMinutes: true }, _count: { _all: true } }),
    db().user.findFirstOrThrow({ where: { id: userId }, select: { walletBalance: true, loyaltyPoints: true } }),
    db().userMembership.findFirst({ where: { userId, status: 'ACTIVE', endsAt: { gt: now } }, orderBy: { endsAt: 'desc' }, select: { endsAt: true, membershipPlan: { select: { name: true } } } }),
    db().booking.findMany({ where: { userId, status: { in: ['COMPLETED', 'CANCELLED', 'NO_SHOW'] } }, orderBy: { startAt: 'desc' }, take: 3, select: { id: true, bookingNumber: true, status: true, startAt: true, station: { select: { name: true } } } }),
  ]);
  sendOk(res, {
    upcoming: upcoming ? plain(upcoming) : null,
    gamingMinutes: completed._sum.durationMinutes ?? 0,
    completedBookings: completed._count._all,
    walletBalance: user.walletBalance.toFixed(2),
    loyaltyPoints: user.loyaltyPoints,
    membership: membership ? { name: membership.membershipPlan.name, endsAt: membership.endsAt.toISOString() } : null,
    recent: plain(recent),
  });
});

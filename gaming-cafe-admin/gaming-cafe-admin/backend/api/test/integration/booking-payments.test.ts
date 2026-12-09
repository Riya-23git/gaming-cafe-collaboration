/**
 * Phase 5 booking & payment engine against a real MariaDB + Redis and a local Razorpay double.
 * Covers mandatory scenarios #4 (no double booking), #5 (expired holds release), #6 (late payment success),
 * #7 (duplicate webhook), #8 (refund lifecycle), #9 (extension cannot overlap), #10 (no silent loss when
 * Redis/worker jobs are missing) and #13 (notification failures are logged and recoverable).
 */
import { addDaysIso, localIsoDate } from '@gcs/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { runBookingMaintenance } from '../../src/modules/booking/maintenance.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { saveIntegration } from '../../src/modules/messaging/integrations.js';
import { runAsTenant } from '../../src/tenancy/context.js';
import { invalidateTenantCache, loadTenantSnapshot } from '../../src/tenancy/resolver.js';
import { RazorpayMock } from '../support/razorpay-mock.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
const rz = new RazorpayMock();
const TZ = 'Asia/Kolkata';
let A: TenantFixture;
let B: TenantFixture;
let stop: () => Promise<void>;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let menuItemId: string;
const day = (offset: number) => addDaysIso(localIsoDate(new Date(), TZ), offset);
let keyN = 0;
const key = () => `test-key-${Date.now()}-${keyN++}`;

const me = (who: string, method: 'get' | 'post', path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](`/api/v1/me${path}`).set('Host', A.host).set('Authorization', `Bearer ${tok[who]}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
const admin = (who: 'manager' | 'staff', method: 'get' | 'post', path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](`/api/v1/admin${path}`).set('Host', A.host).set('Authorization', `Bearer ${tok[who]}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
const slot = (stationIdx: number, date: string, startMinute: number, durationMinutes = 60, extra: object = {}) => ({ stationId: A.stationIds[stationIdx]!, date, startMinute, durationMinutes, players: 1, ...extra });
const reserve = async (who: string, body: object) => (await me(who, 'post', '/bookings', body).expect(201)).body.data as { id: string; status: string; bookingNumber: string };
const payOnline = async (who: string, bookingId: string) => (await me(who, 'post', `/bookings/${bookingId}/pay`, { method: 'ONLINE' }, { 'Idempotency-Key': key() }).expect(200)).body.data as { orderId: string; amount: number; paymentId: string; keyId: string };
const webhook = (event: string, entity: { payment?: object; refund?: object }, eventId?: string) => {
  const w = rz.webhook(event, entity, eventId);
  return request(app).post('/api/v1/webhooks/razorpay').set('Host', A.host).set(w.headers).send(w.body);
};
const booking = (id: string) => basePrisma().booking.findUniqueOrThrow({ where: { id } });
const expireNow = async (id: string) => {
  await basePrisma().booking.update({ where: { id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
  await runBookingMaintenance();
};
/** The per-customer limits (open holds, reservations per 5 min) are product rules; tests reset them between cases. */
beforeEach(async () => {
  const keys = await redis().keys('*:rl:*');
  if (keys.length) await redis().del(...keys);
});
async function releaseHolds(who: string) {
  await basePrisma().booking.updateMany({ where: { userId: uid[who], status: { in: ['HELD', 'PENDING_PAYMENT'] } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
  await runBookingMaintenance();
}
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  await resetDatabase();
  await rz.start(4599);
  A = await createTenantFixture('alpha', { stationCount: 3 });
  B = await createTenantFixture('bravo');
  const db = basePrisma();
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '06:00', close: '23:30' }]]));
  await db.branch.updateMany({ data: { openingHours: hours } });
  await db.station.updateMany({ where: { tenantId: A.tenantId }, data: { maxPlayers: 4 } });
  const cat = await db.menuCategory.create({ data: { tenantId: A.tenantId, name: 'Snacks', slug: 'snacks' } });
  menuItemId = (await db.menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Fries', price: '80.00', trackInventory: true, stockQuantity: 5 } })).id;
  await runAsTenant((await loadTenantSnapshot(A.tenantId))!, () => saveIntegration('RAZORPAY', { keyId: rz.keyId }, { keySecret: rz.keySecret, webhookSecret: rz.webhookSecret }));
  await addStaff(A.tenantId, '+919700000101', 'MANAGER');
  await addStaff(A.tenantId, '+919700000102', 'STAFF');
  await basePrisma().staff.updateMany({ where: { tenantId: A.tenantId }, data: { allBranches: true } }); // staff bookings check branch access
  stop = startMessagingWorkers();
  for (const [who, phone, host, base] of [
    ['c1', '+919700000001', A.host, '/api/v1/auth'],
    ['c2', '+919700000002', A.host, '/api/v1/auth'],
    ['cB', '+919700000003', B.host, '/api/v1/auth'],
    ['manager', '+919700000101', A.host, '/api/v1/admin/auth'],
    ['staff', '+919700000102', A.host, '/api/v1/admin/auth'],
  ] as const) {
    const r = (await otpLogin(app, host, phone, base)).res.body.data;
    tok[who] = r.accessToken;
    uid[who] = r.profile.id ?? r.profile.userId;
  }
});

afterAll(async () => {
  await stop();
  await closeMessagingQueues();
  await rz.stop();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('server-side quote', () => {
  it('prices the session, food, coupons and points on the server', async () => {
    const base = await me('c1', 'post', '/bookings/quote', slot(0, day(1), 600)).expect(200);
    expect(base.body.data).toMatchObject({ sessionSubtotal: '150.00', total: '150.00', advancePercent: 100, advanceRequired: '150.00', coupon: { status: 'NONE' } });

    await admin('manager', 'post', '/coupons', { code: 'WELCOME10', type: 'PERCENT', value: '10', firstBookingOnly: true, usageLimit: 1 }).expect(201);
    await admin('manager', 'post', '/coupons', { code: 'BIG', type: 'FLAT', value: '50', minOrderAmount: '500' }).expect(201);
    await admin('manager', 'post', '/coupons', { code: 'welcome10', type: 'FLAT', value: '5' }).expect(409);
    await admin('manager', 'post', `/customers/${uid.c1}/points`, { points: 200, reason: 'Welcome bonus' }).expect(200);

    const q = await me('c1', 'post', '/bookings/quote', { ...slot(0, day(1), 600), couponCode: 'welcome10', redeemPoints: 500, food: [{ menuItemId, quantity: 2 }] }).expect(200);
    // 150 session + 160 food − 15 coupon (10% of session) = 295; points capped at 50% = 147 points
    expect(q.body.data).toMatchObject({ foodSubtotal: '160.00', couponDiscount: '15.00', coupon: { status: 'APPLIED', code: 'WELCOME10' }, loyalty: { available: 200, redeemed: 147, discount: '147.00' }, total: '148.00' });
    const bad = await me('c1', 'post', '/bookings/quote', { ...slot(0, day(1), 600), couponCode: 'BIG' }).expect(200);
    expect(bad.body.data.coupon).toMatchObject({ status: 'INVALID', message: expect.stringMatching(/at least ₹500/) });
    await me('c1', 'post', '/bookings/quote', slot(0, day(1), 615)).expect(422); // off the 30-min grid
    await me('c1', 'post', '/bookings/quote', slot(0, day(1), 1380)).expect(422); // past closing time
    await me('c1', 'post', '/bookings/quote', { ...slot(0, day(1), 600), food: [{ menuItemId, quantity: 6 }] }).expect(409); // only 5 in stock
  });
});

describe('mandatory #4: two customers cannot book the same slot', () => {
  it('six simultaneous reservations for one slot: exactly one wins', async () => {
    const body = slot(1, day(2), 720);
    const results = await Promise.all([...Array(3).fill('c1'), ...Array(3).fill('c2')].map((who: string) => me(who, 'post', '/bookings', body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => /already booked/.test(r.body.error.message))).toBe(true);
    expect(await basePrisma().bookingSlot.count({ where: { stationId: A.stationIds[1], tenantId: A.tenantId } })).toBe(4);
    // Availability reflects the hold immediately.
    const av = await request(app).get(`/api/v1/public/availability?date=${day(2)}&startMinute=720&durationMinutes=60`).set('Host', A.host).expect(200);
    expect(av.body.data.available.map((s: { id: string }) => s.id)).not.toContain(A.stationIds[1]);
  });
});

describe('mandatory #5: expired holds release everything', () => {
  it('slots, coupon use, redeemed points and food stock come back', async () => {
    const before = await basePrisma().user.findUniqueOrThrow({ where: { id: uid.c1 } });
    const b = await reserve('c1', { ...slot(0, day(3), 600), couponCode: 'WELCOME10', redeemPoints: 100, food: [{ menuItemId, quantity: 2 }] });
    expect(b.status).toBe('HELD');
    const db = basePrisma();
    expect(await db.coupon.findFirstOrThrow({ where: { code: 'WELCOME10' } })).toMatchObject({ usedCount: 1 });
    expect((await db.user.findUniqueOrThrow({ where: { id: uid.c1 } })).loyaltyPoints).toBe(before.loyaltyPoints - 100);
    expect((await db.menuItem.findUniqueOrThrow({ where: { id: menuItemId } })).stockQuantity).toBe(3);
    // The coupon is exhausted for everyone while the hold lives.
    expect((await me('c2', 'post', '/bookings/quote', { ...slot(2, day(3), 600), couponCode: 'WELCOME10' }).expect(200)).body.data.coupon.status).toBe('INVALID');

    await expireNow(b.id); // no BullMQ worker runs in this suite: the DB sweep alone must do it (#10)
    expect((await booking(b.id)).status).toBe('EXPIRED');
    expect(await db.bookingSlot.count({ where: { bookingId: b.id } })).toBe(0);
    expect(await db.coupon.findFirstOrThrow({ where: { code: 'WELCOME10' } })).toMatchObject({ usedCount: 0 });
    expect((await db.user.findUniqueOrThrow({ where: { id: uid.c1 } })).loyaltyPoints).toBe(before.loyaltyPoints);
    expect((await db.menuItem.findUniqueOrThrow({ where: { id: menuItemId } })).stockQuantity).toBe(5);
    expect(await db.order.findFirstOrThrow({ where: { bookingId: b.id } })).toMatchObject({ status: 'CANCELLED' });
    // Someone else can book the slot now; paying the expired hold is refused.
    await reserve('c2', slot(0, day(3), 600));
    await me('c1', 'post', `/bookings/${b.id}/pay`, { method: 'ONLINE' }, { 'Idempotency-Key': key() }).expect(409);
  });
});

describe('online payment with Razorpay (per-cafe account)', () => {
  let bookingId: string;
  it('creates an order for the advance; Idempotency-Key replays the same order', async () => {
    bookingId = (await reserve('c1', slot(0, day(4), 600))).id;
    const k = key();
    const first = await me('c1', 'post', `/bookings/${bookingId}/pay`, { method: 'ONLINE' }, { 'Idempotency-Key': k }).expect(200);
    const again = await me('c1', 'post', `/bookings/${bookingId}/pay`, { method: 'ONLINE' }, { 'Idempotency-Key': k }).expect(200);
    expect(again.body.data.orderId).toBe(first.body.data.orderId);
    expect(first.body.data).toMatchObject({ keyId: rz.keyId, amount: 15000, currency: 'INR' });
    expect(JSON.stringify(first.body)).not.toContain(rz.keySecret);
    await me('c1', 'post', `/bookings/${bookingId}/pay`, { method: 'ONLINE', payFull: true }, { 'Idempotency-Key': k }).expect(422);
    await me('c1', 'post', `/bookings/${bookingId}/pay`, { method: 'ONLINE' }).expect(422); // key required
    expect((await booking(bookingId)).status).toBe('PENDING_PAYMENT');
  });

  it('never confirms from a forged browser callback; confirms from verified provider data', async () => {
    const order = (await basePrisma().payment.findFirstOrThrow({ where: { bookingId } })).providerOrderId!;
    const paid = rz.pay(order);
    await me('c1', 'post', '/payments/verify', { ...paid, razorpay_signature: 'f'.repeat(64) }).expect(422);
    expect((await booking(bookingId)).status).toBe('PENDING_PAYMENT');
    // A valid signature for a payment Razorpay reports as failed does not confirm either.
    const failed = rz.pay(order, 'failed');
    expect((await me('c1', 'post', '/payments/verify', failed).expect(200)).body.data.paymentStatus).toBe('FAILED');
    expect((await booking(bookingId)).status).toBe('PENDING_PAYMENT');

    const ok = await me('c1', 'post', '/payments/verify', paid).expect(200);
    expect(ok.body.data).toMatchObject({ paymentStatus: 'CAPTURED', bookingStatus: 'CONFIRMED' });
    const b = await booking(bookingId);
    expect(b).toMatchObject({ status: 'CONFIRMED' });
    expect(b.amountPaid.toFixed(2)).toBe('150.00');
    const attempts = await basePrisma().paymentAttempt.findMany({ where: { payment: { bookingId } }, orderBy: { attemptNo: 'asc' } });
    // One order (the replayed request did not create another), a forged callback, a declined attempt, then the capture.
    expect(attempts.map((a) => a.status)).toEqual(['CREATED', 'FAILED', 'FAILED', 'CAPTURED']);
    // 5 points per ₹100 → 7 points on ₹150
    expect(await basePrisma().loyaltyTransaction.findFirst({ where: { bookingId, type: 'EARN' } })).toMatchObject({ points: 7 });
    const detail = await me('c1', 'get', `/bookings/${bookingId}`).expect(200);
    expect(detail.body.data).toMatchObject({ status: 'CONFIRMED', balanceDue: '0.00' });
    expect(detail.body.data.qrSvg).toMatch(/^<svg/);
    expect(JSON.stringify(detail.body)).not.toContain('qrToken');
    await waitFor(() => basePrisma().notification.findFirst({ where: { userId: uid.c1, templateKey: 'booking_confirmed', status: 'SENT' } }));
  });
});

describe('mandatory #7: duplicate Razorpay webhooks', () => {
  it('apply the payment once; invalid signatures are rejected', async () => {
    const b = await reserve('c2', slot(2, day(4), 600));
    const { orderId } = await payOnline('c2', b.id);
    const { payment } = rz.pay(orderId);
    const first = await webhook('payment.captured', { payment }, 'evt_dup_1').expect(200);
    expect(first.body.data.status).toBe('PROCESSED');
    const dup = await webhook('payment.captured', { payment }, 'evt_dup_1').expect(200);
    expect(dup.body.data).toEqual({ duplicate: true });
    // A different event for the same payment (order.paid) is a no-op at the payment level.
    await webhook('order.paid', { payment }, 'evt_dup_2').expect(200);
    const db = basePrisma();
    expect(await db.webhookEvent.count({ where: { eventId: 'evt_dup_1' } })).toBe(1);
    expect(await db.payment.count({ where: { bookingId: b.id, status: 'CAPTURED' } })).toBe(1);
    expect((await booking(b.id)).amountPaid.toFixed(2)).toBe('150.00');
    expect(await db.loyaltyTransaction.count({ where: { bookingId: b.id, type: 'EARN' } })).toBe(1);
    // A late "payment.failed" for a captured payment cannot downgrade it.
    await webhook('payment.failed', { payment: { ...payment, status: 'failed' } }, 'evt_dup_3').expect(200);
    expect(await db.payment.findFirstOrThrow({ where: { bookingId: b.id } })).toMatchObject({ status: 'CAPTURED' });
    // Forged signature.
    const w = rz.webhook('payment.captured', { payment });
    await request(app).post('/api/v1/webhooks/razorpay').set('Host', A.host).set({ ...w.headers, 'x-razorpay-signature': '0'.repeat(64) }).send(w.body).expect(400);
    expect(await db.webhookEvent.count({ where: { eventId: w.headers['x-razorpay-event-id'] } })).toBe(0);
  });
});

describe('mandatory #6: late payment success', () => {
  it('re-acquires the slots when they are still free', async () => {
    const b = await reserve('c1', slot(1, day(5), 600));
    const { orderId } = await payOnline('c1', b.id);
    await expireNow(b.id);
    expect((await booking(b.id)).status).toBe('EXPIRED');
    const { payment } = rz.pay(orderId);
    await webhook('payment.captured', { payment }).expect(200);
    expect((await booking(b.id)).status).toBe('CONFIRMED');
    expect(await basePrisma().bookingSlot.count({ where: { bookingId: b.id } })).toBe(4);
    const hist = await basePrisma().bookingStatusHistory.findMany({ where: { bookingId: b.id }, orderBy: { createdAt: 'asc' } });
    expect(hist.map((h) => h.toStatus)).toEqual(['HELD', 'PENDING_PAYMENT', 'EXPIRED', 'CONFIRMED']);
  });

  it('refunds automatically when someone else took the slot', async () => {
    const b = await reserve('c1', slot(1, day(5), 780));
    const { orderId } = await payOnline('c1', b.id);
    await expireNow(b.id);
    const taken = await reserve('c2', slot(1, day(5), 780));
    const paid = rz.pay(orderId);
    const r = await me('c1', 'post', '/payments/verify', paid).expect(200);
    expect(r.body.data).toMatchObject({ paymentStatus: 'REFUNDED', bookingStatus: 'EXPIRED' });
    const db = basePrisma();
    expect((await booking(b.id)).status).toBe('EXPIRED');
    expect((await booking(taken.id)).status).toBe('HELD');
    expect(await db.payment.findFirstOrThrow({ where: { bookingId: b.id, status: { not: 'CREATED' } } })).toMatchObject({ status: 'REFUNDED' });
    expect(await db.refund.findFirstOrThrow({ where: { bookingId: b.id } })).toMatchObject({ status: 'PROCESSED' });
    expect(rz.payments.get(paid.razorpay_payment_id)!.status).toBe('refunded');
    await waitFor(() => db.notification.findFirst({ where: { userId: uid.c1, templateKey: 'booking_payment_late' } }));
  });

  it('a payment captured while the customer closed the browser confirms instead of expiring', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const b = await reserve('c2', slot(2, day(5), 600));
    const { orderId } = await payOnline('c2', b.id);
    rz.pay(orderId); // captured at Razorpay; no verify call, no webhook yet
    await expireNow(b.id);
    expect((await booking(b.id)).status).toBe('CONFIRMED');
  });
});

describe('mandatory #8: refund lifecycle', () => {
  async function confirmedOnline(who: string, body: object) {
    const b = await reserve(who, body);
    const { orderId } = await payOnline(who, b.id);
    await me(who, 'post', '/payments/verify', rz.pay(orderId)).expect(200);
    return b.id;
  }

  it('customer cancellation before the cutoff refunds per policy and releases the slot', async () => {
    const id = await confirmedOnline('c1', slot(0, day(6), 600));
    const preview = (await me('c1', 'get', `/bookings/${id}`).expect(200)).body.data.cancellation;
    expect(preview).toMatchObject({ allowed: true, beforeCutoff: true, percent: 100, refund: '150.00' });
    const r = await me('c1', 'post', `/bookings/${id}/cancel`, { reason: 'Plans changed' }).expect(200);
    expect(r.body.data).toEqual({ status: 'CANCELLED', refunded: '150.00' });
    const db = basePrisma();
    expect(await db.bookingSlot.count({ where: { bookingId: id } })).toBe(0);
    expect(await db.refund.findFirstOrThrow({ where: { bookingId: id } })).toMatchObject({ status: 'PROCESSED' });
    expect(await db.payment.findFirstOrThrow({ where: { bookingId: id, status: { not: 'CREATED' } } })).toMatchObject({ status: 'REFUNDED' });
    // Earned points were reversed.
    const pts = await db.loyaltyTransaction.findMany({ where: { bookingId: id }, orderBy: { createdAt: 'asc' } });
    expect(pts.map((p) => [p.type, p.points])).toEqual([['EARN', 7], ['REVERSAL', -7]]);
    await waitFor(() => db.notification.findFirst({ where: { userId: uid.c1, templateKey: 'refund_processed' } }));
    await me('c1', 'post', `/bookings/${id}/cancel`).expect(409);
  });

  it('staff partial refunds, wallet refunds, limits and permissions', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const id = await confirmedOnline('c2', slot(0, day(6), 780));
    const paymentId = (await basePrisma().payment.findFirstOrThrow({ where: { bookingId: id, status: 'CAPTURED' } })).id;
    await admin('staff', 'post', '/refunds', { paymentId, amount: '50', reason: 'Controller broken' }, { 'Idempotency-Key': key() }).expect(403);
    const k = key();
    await admin('manager', 'post', '/refunds', { paymentId, amount: '50', reason: 'Controller broken' }, { 'Idempotency-Key': k }).expect(201);
    await admin('manager', 'post', '/refunds', { paymentId, amount: '50', reason: 'Controller broken' }, { 'Idempotency-Key': k }).expect(201); // replay: no second refund
    expect(await basePrisma().refund.count({ where: { paymentId } })).toBe(1);
    expect(await basePrisma().payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: 'PARTIALLY_REFUNDED' });
    await admin('manager', 'post', '/refunds', { paymentId, amount: '101', reason: 'Too much' }, { 'Idempotency-Key': key() }).expect(422);
    const walletBefore = (await basePrisma().user.findUniqueOrThrow({ where: { id: uid.c2 } })).walletBalance.toFixed(2);
    await admin('manager', 'post', '/refunds', { paymentId, amount: '20', reason: 'Goodwill', refundTo: 'WALLET' }, { 'Idempotency-Key': key() }).expect(201);
    expect((await basePrisma().user.findUniqueOrThrow({ where: { id: uid.c2 } })).walletBalance.toFixed(2)).toBe((Number(walletBefore) + 20).toFixed(2));
    expect((await booking(id)).amountRefunded.toFixed(2)).toBe('70.00');
    // Staff can cancel but not with a refund.
    await admin('staff', 'post', `/bookings/${id}/cancel`, { reason: 'Customer called', refundAmount: '10' }).expect(403);
    await admin('manager', 'post', `/bookings/${id}/cancel`, { reason: 'Customer called', refundAmount: '81' }).expect(422);
    await admin('manager', 'post', `/bookings/${id}/cancel`, { reason: 'Customer called', refundAmount: '80' }).expect(200);
    expect(await basePrisma().payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: 'REFUNDED' });
  });

  it('provider failures: retryable ones are resubmitted by the sweep, fatal ones can be retried by staff', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const id1 = await confirmedOnline('c1', slot(1, day(6), 600));
    rz.refundFailure = { kind: 'retryable', times: 1 };
    await me('c1', 'post', `/bookings/${id1}/cancel`).expect(200);
    const db = basePrisma();
    const r1 = await db.refund.findFirstOrThrow({ where: { bookingId: id1 } });
    expect(r1).toMatchObject({ status: 'PENDING', providerRefundId: null });
    await db.refund.update({ where: { id: r1.id }, data: { createdAt: new Date(Date.now() - 120_000) } });
    await runBookingMaintenance();
    expect(await db.refund.findUniqueOrThrow({ where: { id: r1.id } })).toMatchObject({ status: 'PROCESSED' });

    const id2 = await confirmedOnline('c2', slot(1, day(6), 780));
    rz.refundFailure = { kind: 'fatal', times: 1 };
    await me('c2', 'post', `/bookings/${id2}/cancel`).expect(200);
    const r2 = await db.refund.findFirstOrThrow({ where: { bookingId: id2 } });
    expect(r2.status).toBe('FAILED');
    // The reserved amount is released, so the money is visibly still owed to the customer.
    expect((await booking(id2)).amountRefunded.toFixed(2)).toBe('0.00');
    expect(await db.payment.findFirstOrThrow({ where: { bookingId: id2, status: { not: 'CREATED' } } })).toMatchObject({ status: 'CAPTURED' });
    await admin('manager', 'post', `/refunds/${r2.id}/retry`).expect(200);
    expect(await db.refund.findUniqueOrThrow({ where: { id: r2.id } })).toMatchObject({ status: 'PROCESSED' });
    expect((await booking(id2)).amountRefunded.toFixed(2)).toBe('150.00');
  });

  it('a pending refund completes on the refund.processed webhook', async () => {
    const id = await confirmedOnline('c1', slot(2, day(6), 600));
    rz.refundStatus = 'pending';
    await me('c1', 'post', `/bookings/${id}/cancel`).expect(200);
    rz.refundStatus = 'processed';
    const r = await basePrisma().refund.findFirstOrThrow({ where: { bookingId: id } });
    expect(r.status).toBe('PENDING');
    await webhook('refund.processed', { refund: { id: r.providerRefundId, payment_id: 'x', amount: 15000, status: 'processed' } }).expect(200);
    expect(await basePrisma().refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: 'PROCESSED' });
  });
});

describe('mandatory #9: extensions cannot overlap another booking', () => {
  it('rejects overlap, allows free time, prices the extra minutes', async () => {
    const first = await admin('manager', 'post', '/bookings', { ...slot(2, day(7), 840), customerPhone: '98400 11111', customerName: 'Walk In' }).expect(201);
    expect(first.body.data.status).toBe('CONFIRMED');
    await admin('manager', 'post', '/bookings', { ...slot(2, day(7), 930), customerPhone: '98400 22222' }).expect(201); // 15:30
    await admin('manager', 'post', `/bookings/${first.body.data.id}/extend`, { minutes: 60 }).expect(409);
    expect((await booking(first.body.data.id)).endAt.toISOString()).toBe(new Date((await booking(first.body.data.id)).startAt.getTime() + 3_600_000).toISOString());
    const ok = await admin('manager', 'post', `/bookings/${first.body.data.id}/extend`, { minutes: 30 }).expect(200);
    expect(ok.body.data).toMatchObject({ extraAmount: '75.00', total: '225.00', balanceDue: '225.00' });
    expect(await basePrisma().bookingSlot.count({ where: { bookingId: first.body.data.id } })).toBe(6);
    await admin('manager', 'post', `/bookings/${first.body.data.id}/extend`, { minutes: 15 }).expect(422); // off the 30-min grid
  });

  it('customers can extend their own booking only', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const id = (await reserve('c1', slot(0, day(7), 600))).id;
    await me('c1', 'post', `/bookings/${id}/extend`, { minutes: 30 }).expect(409); // still HELD
    const { orderId } = await payOnline('c1', id);
    await me('c1', 'post', '/payments/verify', rz.pay(orderId)).expect(200);
    await me('c2', 'post', `/bookings/${id}/extend`, { minutes: 30 }).expect(404);
    const r = await me('c1', 'post', `/bookings/${id}/extend`, { minutes: 30 }).expect(200);
    expect(r.body.data.balanceDue).toBe('75.00');
    // Pay the balance online.
    const pay = await me('c1', 'post', `/bookings/${id}/pay`, { method: 'ONLINE' }, { 'Idempotency-Key': key() }).expect(200);
    expect(pay.body.data.amount).toBe(7500);
    await me('c1', 'post', '/payments/verify', rz.pay(pay.body.data.orderId)).expect(200);
    expect((await me('c1', 'get', `/bookings/${id}`).expect(200)).body.data.balanceDue).toBe('0.00');
  });
});

describe('wallet', () => {
  it('top-up through Razorpay, pay a booking from the wallet, never below zero', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const t = await me('c2', 'post', '/wallet/topup', { amount: '200' }, { 'Idempotency-Key': key() }).expect(200);
    await me('c2', 'post', '/payments/verify', rz.pay(t.body.data.orderId)).expect(200);
    const w = await me('c2', 'get', '/wallet').expect(200);
    const balance = Number(w.body.data.balance);
    expect(balance).toBeGreaterThanOrEqual(200);
    expect(w.body.data.transactions[0]).toMatchObject({ type: 'TOPUP', amount: '200.00' });

    const b = await reserve('c2', slot(0, day(8), 600));
    const paid = await me('c2', 'post', `/bookings/${b.id}/pay`, { method: 'WALLET' }, { 'Idempotency-Key': key() }).expect(200);
    expect(paid.body.data).toMatchObject({ method: 'WALLET', status: 'CONFIRMED' });
    expect(Number((await me('c2', 'get', '/wallet').expect(200)).body.data.balance)).toBe(balance - 150);

    await admin('manager', 'post', `/customers/${uid.c2}/wallet`, { direction: 'DEBIT', amount: String(balance - 150), reason: 'Test: empty wallet' }, { 'Idempotency-Key': key() }).expect(200);
    const b2 = await reserve('c2', slot(1, day(8), 600));
    await me('c2', 'post', `/bookings/${b2.id}/pay`, { method: 'WALLET' }, { 'Idempotency-Key': key() }).expect(409);
    expect((await booking(b2.id)).status).toBe('HELD');
  });
});

describe('isolation and permissions', () => {
  it('customers see only their own bookings; other cafes see nothing', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const id = (await reserve('c1', slot(2, day(8), 600))).id;
    await me('c2', 'get', `/bookings/${id}`).expect(404);
    await me('c2', 'post', `/bookings/${id}/pay`, { method: 'ONLINE' }, { 'Idempotency-Key': key() }).expect(404);
    await me('c2', 'post', `/bookings/${id}/cancel`).expect(404);
    await request(app).get(`/api/v1/me/bookings/${id}`).set('Host', B.host).set('Authorization', `Bearer ${tok.cB}`).expect(404);
    await request(app).get(`/api/v1/me/bookings/${id}`).set('Host', B.host).set('Authorization', `Bearer ${tok.c1}`).expect(401);
    await request(app).get('/api/v1/admin/bookings').set('Host', A.host).set('Authorization', `Bearer ${tok.c1}`).expect(401);
    expect((await admin('staff', 'get', '/bookings').expect(200)).body.meta.total).toBeGreaterThan(0);
    await admin('staff', 'get', '/payments').expect(403);
    // Webhook for cafe A's payment sent to cafe B's host: B has no Razorpay configured → rejected, nothing applied.
    const w = rz.webhook('payment.captured', { payment: { id: 'pay_x', order_id: 'order_x', amount: 100, status: 'captured' } });
    await request(app).post('/api/v1/webhooks/razorpay').set('Host', B.host).set(w.headers).send(w.body).expect(400);
  });
});

describe('cafe rules', () => {
  it('0% advance confirms at once; staff can mark no-show only after the grace period', async () => {
    const db = basePrisma();
    await db.tenant.update({ where: { id: A.tenantId }, data: { advancePaymentPercent: 0 } });
    await invalidateTenantCache(A.tenantId);
    const b = await reserve('c1', slot(0, day(9), 600));
    expect(b.status).toBe('CONFIRMED');
    await db.tenant.update({ where: { id: A.tenantId }, data: { advancePaymentPercent: 100 } });
    await invalidateTenantCache(A.tenantId);
    await admin('manager', 'post', `/bookings/${b.id}/no-show`).expect(409);
    await db.booking.update({ where: { id: b.id }, data: { startAt: new Date(Date.now() - 20 * 60_000) } });
    await admin('manager', 'post', `/bookings/${b.id}/no-show`).expect(200);
    expect(await booking(b.id)).toMatchObject({ status: 'NO_SHOW' });
    expect(await db.bookingSlot.count({ where: { bookingId: b.id } })).toBe(0);
  });

  it('a customer cannot hoard slots with many open holds', async () => {
    await releaseHolds('c2');
    for (const m of [600, 720, 840]) await reserve('c2', slot(0, day(10), m));
    const r = await me('c2', 'post', '/bookings', slot(1, day(10), 600)).expect(409);
    expect(r.body.error.message).toMatch(/on hold/);
  });
});

describe('mandatory #10 and #13: nothing is silently lost', () => {
  it('reminders are sent once; QUEUED notifications are re-queued; failures are logged', async () => {
    await Promise.all([releaseHolds('c1'), releaseHolds('c2')]);
    const db = basePrisma();
    const b = await reserve('c1', slot(1, day(11), 600));
    const { orderId } = await payOnline('c1', b.id);
    await me('c1', 'post', '/payments/verify', rz.pay(orderId)).expect(200);
    await db.booking.update({ where: { id: b.id }, data: { startAt: new Date(Date.now() + 60 * 60_000), confirmedAt: new Date(Date.now() - 3_600_000) } });
    await runBookingMaintenance();
    await runBookingMaintenance();
    const reminders = await db.notification.findMany({ where: { templateKey: 'booking_reminder', userId: uid.c1 } });
    expect(reminders.filter((n) => (n.data as { bookingId?: string }).bookingId === b.id)).toHaveLength(1);

    // A notification whose job was lost (e.g. Redis down at the time) stays QUEUED in the DB…
    const orphan = await db.notification.create({ data: { tenantId: A.tenantId, userId: uid.c1, channel: 'WHATSAPP', templateKey: 'payment_received', title: 'Payment received', body: '₹1', data: { params: ['₹1', 'test'] }, status: 'QUEUED', createdAt: new Date(Date.now() - 5 * 60_000) } });
    await runBookingMaintenance(); // …and the sweep re-queues it.
    await waitFor(async () => (await db.notification.findUniqueOrThrow({ where: { id: orphan.id } })).status === 'SENT');
    expect(await db.notificationLog.count({ where: { notificationId: orphan.id, status: 'SENT' } })).toBe(1);
  });
});

describe('payment & ledger integrity after every flow in this file (Phase 8 audit)', () => {
  it('no money or ledger mismatches in any cafe', async () => {
    const { runIntegrityAudit } = await import('../../src/modules/audit/integrity.js');
    const report = await runIntegrityAudit();
    const errors = report.byTenant.flatMap((t) => t.findings.filter((f) => f.severity === 'error').map((f) => `${t.slug} ${f.check} ${f.detail}`));
    expect(errors).toEqual([]);
  });
});

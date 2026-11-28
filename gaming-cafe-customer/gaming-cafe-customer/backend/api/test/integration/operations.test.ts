/**
 * Phase 6 counter operations against a real MariaDB + Redis (+ the local Razorpay double):
 * walk-in POS with split payments, sessions (check-in by QR, start, pause/resume, extend, overtime, end),
 * kitchen flow, GST invoices (numbering, tax split, PDF, public link), shifts and cash reconciliation,
 * the maintenance sweep (5-minute warning, overtime flag, auto no-show), payment links, rescheduling,
 * real-time events over Socket.IO, tenant isolation and RBAC.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addDaysIso, addMinutes, localIsoDate, zonedParts } from '@gcs/shared';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { runBookingMaintenance } from '../../src/modules/booking/maintenance.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { saveIntegration } from '../../src/modules/messaging/integrations.js';
import { attachRealtime, REALTIME_PATH } from '../../src/realtime/server.js';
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
let stopWorkers: () => Promise<void>;
let httpServer: Server;
let realtime: ReturnType<typeof attachRealtime>;
let port: number;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let fries: string;
let cola: string;
let keyN = 0;
const key = () => `ops-key-${Date.now()}-${keyN++}`;
const today = () => localIsoDate(new Date(), TZ);

type Method = 'get' | 'post' | 'put';
const call = (host: string, token: string, method: Method, path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](path).set('Host', host).set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
const admin = (who: string, method: Method, path: string, body?: object, headers?: Record<string, string>) => call(A.host, tok[who]!, method, `/api/v1/admin${path}`, body, headers);
const me = (who: string, method: Method, path: string, body?: object) => call(A.host, tok[who]!, method, `/api/v1/me${path}`, body);
const db = () => basePrisma();
const sale = (who: string, body: object, k = key()) => admin(who, 'post', '/pos/sale', body, { 'Idempotency-Key': k });
const pay = (who: string, target: object, payments: object[], k = key()) => admin(who, 'post', '/pos/bill/pay', { target, payments }, { 'Idempotency-Key': k });

/** A confirmed staff booking that covers "now" (current 30-minute slot), so it can be checked in and started. */
async function bookingNow(stationIdx: number, minutes = 60, phone = '+919800000001') {
  const local = zonedParts(new Date(), TZ);
  const startMinute = local.minuteOfDay - (local.minuteOfDay % 30);
  const r = await admin('manager', 'post', '/bookings', { customerPhone: phone, customerName: 'Asha', stationId: A.stationIds[stationIdx], date: today(), startMinute, durationMinutes: minutes, players: 1 }).expect(201);
  return r.body.data.id as string;
}
async function endAllSessions() {
  await db().gameSession.updateMany({ where: { tenantId: A.tenantId, status: { in: ['ACTIVE', 'PAUSED'] } }, data: { status: 'ENDED', runningStationId: null, endedAt: new Date() } });
  await db().booking.updateMany({ where: { tenantId: A.tenantId, status: { in: ['IN_PROGRESS', 'CHECKED_IN', 'CONFIRMED', 'HELD', 'PENDING_PAYMENT'] } }, data: { status: 'CANCELLED' } });
  await db().bookingSlot.deleteMany({ where: { tenantId: A.tenantId } });
}

beforeEach(async () => {
  const keys = await redis().keys('*:rl:*');
  if (keys.length) await redis().del(...keys);
});

beforeAll(async () => {
  await resetDatabase();
  await rz.start(4599);
  A = await createTenantFixture('opsa', { stationCount: 4 });
  B = await createTenantFixture('opsb');
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  await db().branch.update({ where: { id: A.branchId }, data: { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', upiVpa: 'opsa@okaxis' } });
  await db().station.updateMany({ where: { tenantId: A.tenantId }, data: { maxPlayers: 4 } });
  const cat = await db().menuCategory.create({ data: { tenantId: A.tenantId, name: 'Snacks', slug: 'snacks' } });
  fries = (await db().menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Fries', price: '100.00', taxRatePercent: '5.00', trackInventory: true, stockQuantity: 20 } })).id;
  cola = (await db().menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Cola', price: '50.00', taxRatePercent: '18.00' } })).id;
  await runAsTenant((await loadTenantSnapshot(A.tenantId))!, () => saveIntegration('RAZORPAY', { keyId: rz.keyId }, { keySecret: rz.keySecret, webhookSecret: rz.webhookSecret }));
  await addStaff(A.tenantId, '+919700000201', 'MANAGER');
  await addStaff(A.tenantId, '+919700000202', 'STAFF');
  await addStaff(A.tenantId, '+919700000203', 'STAFF'); // will be restricted to no branch
  await addStaff(B.tenantId, '+919700000204', 'MANAGER');
  await db().staff.updateMany({ data: { allBranches: true } });
  stopWorkers = startMessagingWorkers();
  for (const [who, phone, host, base] of [
    ['c1', '+919800000001', A.host, '/api/v1/auth'],
    ['c2', '+919800000002', A.host, '/api/v1/auth'],
    ['manager', '+919700000201', A.host, '/api/v1/admin/auth'],
    ['staff', '+919700000202', A.host, '/api/v1/admin/auth'],
    ['outsider', '+919700000203', A.host, '/api/v1/admin/auth'],
    ['managerB', '+919700000204', B.host, '/api/v1/admin/auth'],
  ] as const) {
    const r = (await otpLogin(app, host, phone, base)).res.body.data;
    tok[who] = r.accessToken;
    uid[who] = r.profile.id ?? r.profile.userId;
  }
  const outsider = await db().staff.findFirstOrThrow({ where: { user: { phone: '+919700000203' } } });
  await db().staff.update({ where: { id: outsider.id }, data: { allBranches: false } });
  httpServer = createServer(app);
  realtime = attachRealtime(httpServer);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  port = (httpServer.address() as AddressInfo).port;
});

afterAll(async () => {
  await realtime.close();
  await new Promise((r) => httpServer.close(r));
  await stopWorkers();
  await closeMessagingQueues();
  await rz.stop();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('shifts and the cash drawer', () => {
  it('cash needs an open shift; one open shift per person', async () => {
    const r = await sale('staff', { branchId: A.branchId, food: [{ menuItemId: cola, quantity: 1 }], payments: [{ method: 'CASH', amount: '50.00' }] }).expect(409);
    expect(r.body.error.message).toMatch(/Open your shift/);
    await admin('staff', 'post', '/shifts', { branchId: A.branchId, openingCash: '1000.00' }).expect(201);
    await admin('staff', 'post', '/shifts', { branchId: A.branchId, openingCash: '1000.00' }).expect(409);
    const att = await db().staffAttendance.findFirst({ where: { tenantId: A.tenantId, staff: { user: { phone: '+919700000202' } } } });
    expect(att?.clockInAt).toBeTruthy();
  });
});

describe('walk-in POS', () => {
  it('starts a walk-in session with food, splits cash + UPI, gives change and sends food to the kitchen', async () => {
    const preview = await admin('staff', 'post', '/pos/sale/preview', { branchId: A.branchId, session: { stationId: A.stationIds[0], durationMinutes: 60 }, food: [{ menuItemId: fries, quantity: 2 }] }).expect(200);
    expect(preview.body.data).toMatchObject({ session: '150.00', foodTotal: '200.00', total: '350.00' });

    const r = await sale('staff', {
      branchId: A.branchId,
      customer: { phone: '+919811111111', name: 'Walk In' },
      session: { stationId: A.stationIds[0], durationMinutes: 60 },
      food: [{ menuItemId: fries, quantity: 2 }],
      payments: [
        { method: 'CASH', amount: '200.00', tendered: '500.00' },
        { method: 'UPI', amount: '150.00', reference: 'UTR123456' },
      ],
    }).expect(201);
    const d = r.body.data;
    expect(d.customerCreated).toBe(true);
    expect(d.change).toBe('300.00');
    expect(d.bill).toMatchObject({ kind: 'BOOKING', status: 'IN_PROGRESS', total: '350.00', paid: '350.00', balance: '0.00' });
    const bookingId = d.target.bookingId as string;
    const session = await db().gameSession.findFirstOrThrow({ where: { bookingId } });
    expect(session).toMatchObject({ status: 'ACTIVE', runningStationId: A.stationIds[0] });
    expect(Math.round((session.scheduledEndAt.getTime() - session.startedAt.getTime()) / 60_000)).toBe(60);
    const order = await db().order.findFirstOrThrow({ where: { bookingId } });
    expect(order).toMatchObject({ status: 'CONFIRMED', source: 'POS' });
    expect((await db().menuItem.findUniqueOrThrow({ where: { id: fries } })).stockQuantity).toBe(18);
    const cash = await db().cashTransaction.findMany({ where: { tenantId: A.tenantId, type: 'SALE' } });
    expect(cash.map((c) => c.amount.toFixed(2))).toEqual(['200.00']);

    const floor = await admin('staff', 'get', '/floor').expect(200);
    const st = floor.body.data.stations.find((s: { id: string }) => s.id === A.stationIds[0]);
    expect(st).toMatchObject({ state: 'IN_USE', session: { bookingId, walkIn: true, balanceDue: '0.00', openOrders: 1 } });
    expect(floor.body.data.counts.inUse).toBe(1);

    const kitchen = await admin('staff', 'get', '/kitchen').expect(200);
    expect(kitchen.body.data.orders.map((o: { id: string }) => o.id)).toContain(order.id);

    // The station is busy: a second walk-in on it is refused.
    await sale('staff', { branchId: A.branchId, session: { stationId: A.stationIds[0], durationMinutes: 30 } }).expect(409);
  });

  it('two counters starting a walk-in on the same free station at once: exactly one wins', async () => {
    const results = await Promise.all([0, 1, 2].map(() => sale('staff', { branchId: A.branchId, session: { stationId: A.stationIds[1], durationMinutes: 30 } })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await db().gameSession.count({ where: { stationId: A.stationIds[1], status: 'ACTIVE' } })).toBe(1);
  });

  it('replaying the same Idempotency-Key returns the first result instead of a second sale', async () => {
    const k = key();
    const body = { branchId: A.branchId, food: [{ menuItemId: cola, quantity: 2 }], payments: [{ method: 'CARD', amount: '100.00', reference: 'SLIP-9' }] };
    const one = await sale('staff', body, k).expect(201);
    const two = await sale('staff', body, k).expect(201);
    expect(two.body.data.target).toEqual(one.body.data.target);
    expect(await db().order.count({ where: { tenantId: A.tenantId, bookingId: null, total: '100.00' } })).toBe(1);
    // Food-only sale is paid in full → invoice issued automatically.
    expect(await db().taxInvoice.count({ where: { orderId: one.body.data.target.orderId, status: 'ISSUED' } })).toBe(1);
  });

  it('food-only sales must be paid in full; overpaying and online tenders are refused', async () => {
    await sale('staff', { branchId: A.branchId, food: [{ menuItemId: cola, quantity: 1 }], payments: [{ method: 'UPI', amount: '20.00' }] }).expect(422);
    await sale('staff', { branchId: A.branchId, food: [{ menuItemId: cola, quantity: 1 }], payments: [{ method: 'UPI', amount: '80.00' }] }).expect(422);
    await sale('staff', { branchId: A.branchId, food: [{ menuItemId: cola, quantity: 1 }], payments: [{ method: 'ONLINE', amount: '50.00' }] }).expect(422);
  });

  it('staff discounts are capped at the cafe limit; managers can go further; never below what was paid', async () => {
    const r = await sale('staff', { branchId: A.branchId, session: { stationId: A.stationIds[2], durationMinutes: 60 } }).expect(201);
    const target = r.body.data.target;
    const over = await admin('staff', 'post', '/pos/bill/discount', { target, discount: { type: 'PERCENT', value: '20', reason: 'Regular customer' } }).expect(403);
    expect(over.body.error.message).toMatch(/above 10% need a manager/);
    await admin('staff', 'post', '/pos/bill/discount', { target, discount: { type: 'AMOUNT', value: '15.00', reason: 'Controller issue' } }).expect(200);
    const m = await admin('manager', 'post', '/pos/bill/discount', { target, discount: { type: 'PERCENT', value: '20', reason: 'Owner friend' } }).expect(200);
    expect(m.body.data.bill).toMatchObject({ gross: '150.00', discount: '45.00', total: '105.00', balance: '105.00' });
    await admin('manager', 'post', '/pos/bill/discount', { target, discount: { type: 'AMOUNT', value: '200.00', reason: 'Too much' } }).expect(422);
    // Wallet tender with no customer on the bill is refused.
    await pay('staff', target, [{ method: 'WALLET', amount: '10.00' }]).expect(422);
  });
});

describe('sessions: check-in, start, extend, pause, overtime, end (mandatory #9 for running sessions)', () => {
  let bookingId: string;
  let sessionId: string;

  it('checks a booking in by its QR code and starts the session; the station cannot run two sessions', async () => {
    await endAllSessions();
    bookingId = await bookingNow(3, 60);
    // An online pre-order stays out of the kitchen until the session starts.
    await db().order.create({ data: { tenantId: A.tenantId, orderNumber: 'OD-PRE-1', branchId: A.branchId, bookingId, status: 'PENDING', source: 'ONLINE', subtotal: '0.00', total: '0.00' } });
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    await admin('staff', 'post', '/check-in', { code: 'GCS-BK:wrongtokenwrongtoken' }).expect(404);
    const r = await admin('staff', 'post', '/check-in', { code: `GCS-BK:${b.qrToken}` }).expect(200);
    expect(r.body.data).toMatchObject({ status: 'IN_PROGRESS' });
    sessionId = r.body.data.sessionId;
    expect((await db().order.findFirstOrThrow({ where: { orderNumber: 'OD-PRE-1' } })).status).toBe('CONFIRMED');
    await admin('staff', 'post', `/bookings/${bookingId}/start`).expect(409);
    // The DB guard itself: a second running session on the same station violates UNIQUE(tenant, running_station_id).
    const other = await db().booking.create({
      data: { tenantId: A.tenantId, bookingNumber: 'BK-GUARD', branchId: A.branchId, stationId: A.stationIds[3]!, status: 'CONFIRMED', startAt: addMinutes(new Date(), 600), endAt: addMinutes(new Date(), 660), durationMinutes: 60, subtotal: '0.00', total: '0.00', advanceRequired: '0.00', pricingSnapshot: {}, qrToken: `guard-${Date.now()}` },
    });
    await expect(db().gameSession.create({ data: { tenantId: A.tenantId, bookingId: other.id, branchId: A.branchId, stationId: A.stationIds[3]!, status: 'ACTIVE', startedAt: new Date(), scheduledEndAt: new Date(), runningStationId: A.stationIds[3]! } })).rejects.toThrow(/Unique constraint/);
  });

  it('extends a running session, but never over the next booking', async () => {
    const before = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    const p = await admin('staff', 'post', `/sessions/${sessionId}/extend`, { minutes: 30, preview: true }).expect(200);
    expect(p.body.data).toMatchObject({ preview: true, available: true, extraAmount: '75.00' });
    await admin('staff', 'post', `/sessions/${sessionId}/extend`, { minutes: 30 }).expect(200);
    const after = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(after.scheduledEndAt.getTime() - before.scheduledEndAt.getTime()).toBe(30 * 60_000);
    // Someone books right after → a further extension would overlap and is refused (slot constraint).
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    const local = zonedParts(b.endAt, TZ);
    // Keep the follow-up booking inside the same day (a booking may not run past midnight), so this passes at any hour:
    // late at night the remaining time is shorter than the 60-minute minimum, which is lowered for this one booking.
    const minutes = Math.min(60, 1440 - local.minuteOfDay);
    if (minutes < 60) {
      await db().tenant.update({ where: { id: A.tenantId }, data: { minBookingMinutes: 15 } });
      await invalidateTenantCache(A.tenantId);
    }
    try {
      await admin('manager', 'post', '/bookings', { customerPhone: '+919800000002', stationId: A.stationIds[3], date: local.isoDate, startMinute: local.minuteOfDay, durationMinutes: minutes, players: 1 }).expect(201);
    } finally {
      if (minutes < 60) {
        await db().tenant.update({ where: { id: A.tenantId }, data: { minBookingMinutes: 60 } });
        await invalidateTenantCache(A.tenantId);
      }
    }
    const clash = await admin('staff', 'post', `/sessions/${sessionId}/extend`, { minutes: 30 }).expect(409);
    expect(clash.body.error.message).toMatch(/booked right after/);
  });

  it('pause is off by default; when enabled, resume gives the paused time back', async () => {
    await admin('staff', 'post', `/sessions/${sessionId}/pause`).expect(403);
    await db().tenant.update({ where: { id: A.tenantId }, data: { allowSessionPause: true, maxPauseMinutes: 30 } });
    await invalidateTenantCache(A.tenantId);
    await admin('staff', 'post', `/sessions/${sessionId}/pause`).expect(200);
    await admin('staff', 'post', `/sessions/${sessionId}/pause`).expect(409);
    const paused = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    // Pretend the pause lasted 10 minutes. The next booking starts right at the reserved end, so only time up
    // to that booking can be credited (here: none beyond the current end) — the customer is told why.
    await db().gameSession.update({ where: { id: sessionId }, data: { pausedAt: new Date(paused.pausedAt!.getTime() - 10 * 60_000) } });
    const r = await admin('staff', 'post', `/sessions/${sessionId}/resume`).expect(200);
    const resumed = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(resumed.status).toBe('ACTIVE');
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(resumed.scheduledEndAt.getTime()).toBeLessThanOrEqual(b.endAt.getTime());
    if (resumed.scheduledEndAt.getTime() - paused.scheduledEndAt.getTime() < 10 * 60_000) expect(r.body.data.note).toMatch(/booked next|allowance/);
    expect(await db().sessionEvent.count({ where: { sessionId, type: { in: ['PAUSE', 'RESUME'] } } })).toBe(2);
  });

  it('5-minute warning is sent once; overtime is flagged once', async () => {
    const s = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    await db().gameSession.update({ where: { id: sessionId }, data: { scheduledEndAt: addMinutes(new Date(), 4), warningSentAt: null } });
    let r = await runBookingMaintenance();
    expect(r.warnings).toBe(1);
    r = await runBookingMaintenance();
    expect(r.warnings).toBe(0);
    expect(await db().sessionEvent.count({ where: { sessionId, type: 'WARNING_SENT' } })).toBe(1);
    expect(await db().notification.count({ where: { tenantId: A.tenantId, templateKey: 'session_ending' } })).toBe(1);
    // 20 minutes over (grace 5) → flagged once; ending bills 30 minutes (two 15-minute blocks).
    await db().gameSession.update({ where: { id: sessionId }, data: { scheduledEndAt: addMinutes(new Date(), -20) } });
    expect((await runBookingMaintenance()).overtime).toBe(1);
    expect((await runBookingMaintenance()).overtime).toBe(0);
    expect(s.status).toBe('ACTIVE');
  });

  it('ending bills overtime (waiving needs a reason), completes the booking and frees the station', async () => {
    const p = await admin('staff', 'get', `/sessions/${sessionId}/end-preview`).expect(200);
    expect(p.body.data).toMatchObject({ overtimeMinutes: 30, overtimeAmount: '75.00' });
    await admin('staff', 'post', `/sessions/${sessionId}/end`, { waiveOvertime: true }).expect(422);
    const r = await admin('staff', 'post', `/sessions/${sessionId}/end`, {}).expect(200);
    expect(r.body.data).toMatchObject({ overtimeMinutes: 30, overtimeAmount: '75.00' });
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(b.status).toBe('COMPLETED');
    expect(await db().bookingSlot.count({ where: { bookingId } })).toBe(0);
    const s = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(s).toMatchObject({ status: 'ENDED', runningStationId: null, overtimeMinutes: 30 });
    // Bill: 150 (1 hr) + 75 extension + 75 overtime = 300, nothing paid yet (staff booking pays at the cafe).
    const bill = await admin('staff', 'get', `/pos/bill?bookingId=${bookingId}`).expect(200);
    expect(bill.body.data).toMatchObject({ total: '300.00', balance: '300.00', invoice: null });
    expect(bill.body.data.lines.map((l: { description: string }) => l.description)).toEqual([expect.stringMatching(/^Gaming: .*1 hr/), 'Extension: 30 min', 'Overtime: 30 min']);
  });

  it('settling the bill issues the GST invoice automatically (CGST + SGST, gap-free number)', async () => {
    await pay('staff', { bookingId }, [{ method: 'CARD', amount: '300.00', reference: 'SLIP-1' }]).expect(200);
    const inv = await db().taxInvoice.findFirstOrThrow({ where: { bookingId, status: 'ISSUED' } });
    expect(inv.invoiceNumber).toMatch(/^INV\d{4}-\d{6}$/);
    expect(inv.invoiceNumber.length).toBeLessThanOrEqual(16);
    // 300 incl. 18% GST → taxable 254.24, tax 45.76 split 22.88 + 22.88.
    expect({ taxable: inv.subtotal.toFixed(2), cgst: inv.cgst.toFixed(2), sgst: inv.sgst.toFixed(2), igst: inv.igst.toFixed(2), total: inv.total.toFixed(2) }).toEqual({ taxable: '254.24', cgst: '22.88', sgst: '22.88', igst: '0.00', total: '300.00' });
    expect(inv).toMatchObject({ sellerGstin: '33ABCDE1234F1Z5', placeOfSupply: 'Tamil Nadu (33)' });

    // Issuing again changes nothing; a different buyer GSTIN needs the old one cancelled first.
    const again = await admin('staff', 'post', '/invoices', { target: { bookingId } }).expect(200);
    expect(again.body.data).toMatchObject({ id: inv.id, created: false });
    await admin('staff', 'post', '/invoices', { target: { bookingId }, buyerGstin: '29ABCDE1234F1Z5' }).expect(409);
    // Staff cannot cancel invoices; managers can, and the corrected (inter-state) one gets the next number.
    await admin('staff', 'post', `/invoices/${inv.id}/cancel`, { reason: 'Customer GSTIN' }).expect(403);
    await admin('manager', 'post', `/invoices/${inv.id}/cancel`, { reason: 'Customer GSTIN' }).expect(200);
    const second = await admin('manager', 'post', '/invoices', { target: { bookingId }, buyerGstin: '29ABCDE1234F1Z5', buyerName: 'Acme Pvt Ltd' }).expect(201);
    const inv2 = await db().taxInvoice.findUniqueOrThrow({ where: { id: second.body.data.id } });
    expect(Number(inv2.invoiceNumber.slice(-6))).toBe(Number(inv.invoiceNumber.slice(-6)) + 1);
    expect({ cgst: inv2.cgst.toFixed(2), sgst: inv2.sgst.toFixed(2), igst: inv2.igst.toFixed(2) }).toEqual({ cgst: '0.00', sgst: '0.00', igst: '45.76' });

    const pdf = await admin('staff', 'get', `/invoices/${inv2.id}/pdf`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    await admin('staff', 'get', `/invoices/${inv2.id}/pdf?format=receipt`).expect(200);
    // Public link: works on the cafe's host only.
    await request(app).get(`/api/v1/public/invoices/${inv2.accessToken}.pdf`).set('Host', A.host).expect(200);
    await request(app).get(`/api/v1/public/invoices/${inv2.accessToken}.pdf`).set('Host', B.host).expect(404);
    await request(app).get('/api/v1/public/invoices/not-a-real-token-123456.pdf').set('Host', A.host).expect(404);
  });
});

describe('kitchen and in-session food', () => {
  it('moves orders through the kitchen; cancelling before cooking returns stock and takes it off the bill', async () => {
    await endAllSessions();
    const r = await sale('staff', { branchId: A.branchId, session: { stationId: A.stationIds[0], durationMinutes: 60 }, food: [{ menuItemId: fries, quantity: 1 }] }).expect(201);
    const bookingId = r.body.data.target.bookingId;
    const order = await db().order.findFirstOrThrow({ where: { bookingId } });
    const stock = (await db().menuItem.findUniqueOrThrow({ where: { id: fries } })).stockQuantity;
    await admin('staff', 'post', `/orders/${order.id}/action`, { action: 'SERVE' }).expect(409);
    await admin('staff', 'post', `/orders/${order.id}/action`, { action: 'START' }).expect(200);
    await admin('staff', 'post', `/orders/${order.id}/action`, { action: 'READY' }).expect(200);
    await admin('staff', 'post', `/orders/${order.id}/action`, { action: 'SERVE' }).expect(200);
    expect(await db().order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: 'SERVED' });

    const add = await admin('staff', 'post', `/pos/bookings/${bookingId}/food`, { food: [{ menuItemId: fries, quantity: 2 }] }).expect(200);
    expect(add.body.data.status).toBe('CONFIRMED');
    expect((await db().booking.findUniqueOrThrow({ where: { id: bookingId } })).total.toFixed(2)).toBe('450.00');
    await admin('staff', 'post', `/orders/${add.body.data.orderId}/action`, { action: 'CANCEL' }).expect(422); // reason required
    await admin('staff', 'post', `/orders/${add.body.data.orderId}/action`, { action: 'CANCEL', reason: 'Wrong item' }).expect(200);
    expect((await db().menuItem.findUniqueOrThrow({ where: { id: fries } })).stockQuantity).toBe(stock);
    expect((await db().booking.findUniqueOrThrow({ where: { id: bookingId } })).total.toFixed(2)).toBe('250.00');
  });

  it('customers can order to their station only while their own session runs', async () => {
    await endAllSessions();
    const bookingId = await bookingNow(1, 60, '+919800000001');
    await me('c1', 'post', `/bookings/${bookingId}/food`, { food: [{ menuItemId: cola, quantity: 1 }] }).expect(409);
    await admin('staff', 'post', `/bookings/${bookingId}/start`).expect(200);
    await me('c2', 'post', `/bookings/${bookingId}/food`, { food: [{ menuItemId: cola, quantity: 1 }] }).expect(404);
    const r = await me('c1', 'post', `/bookings/${bookingId}/food`, { food: [{ menuItemId: cola, quantity: 2 }] }).expect(201);
    expect(r.body.data).toMatchObject({ status: 'CONFIRMED', total: '100.00' });
    expect(await db().order.findUniqueOrThrow({ where: { id: r.body.data.orderId } })).toMatchObject({ source: 'IN_SESSION' });
    const detail = await me('c1', 'get', `/bookings/${bookingId}`).expect(200);
    expect(detail.body.data).toMatchObject({ status: 'IN_PROGRESS', canOrderFood: true, session: { status: 'ACTIVE' } });
    expect(detail.body.data.session.remainingSeconds).toBeGreaterThan(0);
  });
});

describe('payment links (online payment at the counter)', () => {
  it('a walk-in bill paid through a Razorpay link is applied once, however often the webhook arrives', async () => {
    // A walk-in bill, paid by link.
    await endAllSessions();
    const r = await sale('staff', { branchId: A.branchId, customer: { phone: '+919800000002' }, session: { stationId: A.stationIds[2], durationMinutes: 30 } }).expect(201);
    const target = r.body.data.target;
    const link = await admin('staff', 'post', '/pos/bill/payment-link', { target }).expect(200);
    expect(link.body.data).toMatchObject({ amount: '75.00', sent: true, reused: false });
    expect(link.body.data.qrSvg).toMatch(/^<svg/);
    const again = await admin('staff', 'post', '/pos/bill/payment-link', { target }).expect(200);
    expect(again.body.data).toMatchObject({ paymentId: link.body.data.paymentId, reused: true });
    const p = await db().payment.findUniqueOrThrow({ where: { id: link.body.data.paymentId } });
    const { payment: paid } = rz.payLink(p.providerOrderId!);
    const w = rz.webhook('payment_link.paid', { payment_link: { id: p.providerOrderId, status: 'paid' }, payment: paid });
    await request(app).post('/api/v1/webhooks/razorpay').set('Host', A.host).set(w.headers).send(w.body).expect(200);
    const dup = rz.webhook('payment_link.paid', { payment_link: { id: p.providerOrderId, status: 'paid' }, payment: paid }, w.headers['x-razorpay-event-id']);
    await request(app).post('/api/v1/webhooks/razorpay').set('Host', A.host).set(dup.headers).send(dup.body).expect(200);
    expect(await db().payment.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'CAPTURED' });
    expect((await db().booking.findUniqueOrThrow({ where: { id: target.bookingId } })).amountPaid.toFixed(2)).toBe('75.00');
    // The check button agrees and does not apply it twice.
    const check = await admin('staff', 'post', `/pos/payments/${p.id}/check`).expect(200);
    expect(check.body.data.status).toBe('CAPTURED');
    expect((await db().booking.findUniqueOrThrow({ where: { id: target.bookingId } })).amountPaid.toFixed(2)).toBe('75.00');
  });

  it('shows an exact-amount UPI QR for the branch UPI ID', async () => {
    const r = await admin('staff', 'get', `/pos/upi-qr?branchId=${A.branchId}&amount=120.50&ref=BK-1`).expect(200);
    expect(r.body.data.uri).toMatch(/^upi:\/\/pay\?pa=opsa%40okaxis&pn=[^&]+&am=120\.50&cu=INR&tn=BK-1$/);
    expect(r.body.data.qrSvg).toMatch(/^<svg/);
  });
});

describe('shift close and cash refunds', () => {
  it('payouts cannot exceed the drawer; cash refunds come out of the drawer; close records the variance', async () => {
    await admin('staff', 'post', '/shifts/me/cash', { type: 'PAYOUT', amount: '99999.00', reason: 'Too much' }).expect(422);
    await admin('staff', 'post', '/shifts/me/cash', { type: 'PAYOUT', amount: '40.00', reason: 'Milk for coffee', expenseCategory: 'Supplies' }).expect(200);
    expect(await db().expense.count({ where: { tenantId: A.tenantId, category: 'Supplies' } })).toBe(1);
    // Refund 50 of the first walk-in's cash payment back in cash.
    const cashPay = await db().payment.findFirstOrThrow({ where: { tenantId: A.tenantId, method: 'CASH' } });
    await admin('manager', 'post', '/refunds', { paymentId: cashPay.id, amount: '50.00', reason: 'Left early', refundTo: 'ORIGINAL' }, { 'Idempotency-Key': key() }).expect(409); // manager has no open shift
    await db().staff.updateMany({ where: { tenantId: A.tenantId, role: 'STAFF' }, data: { permissions: { grant: ['booking:refund'], revoke: [] } } });
    await admin('staff', 'post', '/refunds', { paymentId: cashPay.id, amount: '50.00', reason: 'Left early', refundTo: 'ORIGINAL' }, { 'Idempotency-Key': key() }).expect(201);
    const mine = await admin('staff', 'get', '/shifts/me').expect(200);
    // 1000 float + 200 cash sale − 40 payout − 50 refund = 1110
    expect(mine.body.data).toMatchObject({ expectedCash: '1110.00', cash: { sales: '200.00', payouts: '-40.00', refunds: '-50.00' } });
    const close = await admin('staff', 'post', '/shifts/me/close', { countedCash: '1100.00' }).expect(200);
    expect(close.body.data).toMatchObject({ expectedCash: '1110.00', countedCash: '1100.00', variance: '-10.00' });
    await admin('staff', 'post', '/shifts/me/close', { countedCash: '1100.00' }).expect(409);
    const list = await admin('manager', 'get', '/shifts').expect(200);
    expect(list.body.data[0]).toMatchObject({ status: 'CLOSED', variance: '-10.00' });
    await admin('staff', 'get', '/shifts').expect(403);

    const day = await admin('manager', 'get', `/reports/day-close?date=${today()}`).expect(200);
    expect(day.body.data.payments.byMethod.find((m: { method: string }) => m.method === 'CASH').amount).toBe('200.00');
    expect(day.body.data.shifts[0]).toMatchObject({ variance: '-10.00' });
    expect(Number(day.body.data.invoices.issued)).toBeGreaterThanOrEqual(2);
    const gst = await admin('manager', 'get', `/reports/gst?from=${today()}&to=${today()}`).expect(200);
    expect(gst.body.data.byRate.map((r: { ratePercent: string }) => r.ratePercent)).toEqual(expect.arrayContaining(['18.00']));
    const csv = await admin('manager', 'get', `/reports/gst?from=${today()}&to=${today()}&format=csv`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/Invoice number/);
  });
});

describe('maintenance: automatic no-shows', () => {
  it('only when the cafe turned it on, after the grace period', async () => {
    await endAllSessions();
    const id = await bookingNow(2, 60, '+919800000002');
    await db().booking.update({ where: { id }, data: { startAt: addMinutes(new Date(), -40), endAt: addMinutes(new Date(), 20) } });
    expect((await runBookingMaintenance()).noShows).toBe(0);
    await db().tenant.update({ where: { id: A.tenantId }, data: { autoNoShow: true } });
    await invalidateTenantCache(A.tenantId);
    expect((await runBookingMaintenance()).noShows).toBe(1);
    expect((await db().booking.findUniqueOrThrow({ where: { id } })).status).toBe('NO_SHOW');
    await db().tenant.update({ where: { id: A.tenantId }, data: { autoNoShow: false } });
    await invalidateTenantCache(A.tenantId);
  });
});

describe('calendar and rescheduling', () => {
  it('shows bookings per station and moves a booking only into free time', async () => {
    await endAllSessions();
    const date = addDaysIso(today(), 2);
    const one = await admin('manager', 'post', '/bookings', { customerPhone: '+919800000001', stationId: A.stationIds[0], date, startMinute: 600, durationMinutes: 60, players: 1 }).expect(201);
    await admin('manager', 'post', '/bookings', { customerPhone: '+919800000002', stationId: A.stationIds[1], date, startMinute: 600, durationMinutes: 60, players: 1 }).expect(201);
    const cal = await admin('staff', 'get', `/calendar?from=${date}&days=7`).expect(200);
    expect(cal.body.data.stations).toHaveLength(4);
    expect(cal.body.data.bookings.filter((b: { startAt: string }) => localIsoDate(new Date(b.startAt), TZ) === date)).toHaveLength(2);
    const busy = await admin('manager', 'post', `/bookings/${one.body.data.id}/reschedule`, { stationId: A.stationIds[1], date, startMinute: 630, durationMinutes: 60, preview: true }).expect(200);
    expect(busy.body.data.available).toBe(false);
    await admin('manager', 'post', `/bookings/${one.body.data.id}/reschedule`, { stationId: A.stationIds[1], date, startMinute: 630, durationMinutes: 60 }).expect(409);
    await admin('manager', 'post', `/bookings/${one.body.data.id}/reschedule`, { stationId: A.stationIds[1], date, startMinute: 600, durationMinutes: 90 }).expect(422);
    await admin('staff', 'post', `/bookings/${one.body.data.id}/reschedule`, { stationId: A.stationIds[2], date, startMinute: 660, durationMinutes: 60 }).expect(200);
    const moved = await db().booking.findUniqueOrThrow({ where: { id: one.body.data.id }, include: { bookingSlots: true } });
    expect(moved.stationId).toBe(A.stationIds[2]);
    expect(moved.bookingSlots.every((s) => s.stationId === A.stationIds[2])).toBe(true);
    expect(moved.bookingSlots).toHaveLength(4);
  });
});

describe('real-time (Socket.IO)', () => {
  const connect = (host: string, auth: object) =>
    new Promise<Socket>((resolve, reject) => {
      const s = ioClient(`http://127.0.0.1:${port}`, { path: REALTIME_PATH, transports: ['websocket'], auth, extraHeaders: { Host: host }, reconnection: false, forceNew: true });
      s.on('connect', () => resolve(s));
      s.on('connect_error', (e) => reject(e));
    });
  const next = (s: Socket, event: string, ms = 4000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no ${event}`)), ms);
      s.once(event, (p: Record<string, unknown>) => {
        clearTimeout(t);
        resolve(p);
      });
    });

  it('staff get floor/session events for their cafe; customers only their own booking; other hosts are refused', async () => {
    await endAllSessions();
    const staff = await connect(A.host, { kind: 'staff', token: tok.staff });
    const cust = await connect(A.host, { kind: 'customer', token: tok.c1 });
    const other = await connect(A.host, { kind: 'customer', token: tok.c2 });
    await expect(connect(B.host, { kind: 'staff', token: tok.staff })).rejects.toThrow();
    // Clients cannot pick rooms: there is no handler, so this is ignored.
    other.emit('join', `s:${A.tenantId}`);
    let otherGot = false;
    other.on('session', () => (otherGot = true));

    const sessionEvent = next(staff, 'session');
    const customerEvent = next(cust, 'session');
    const bookingId = await bookingNow(3, 60, '+919800000001');
    await admin('staff', 'post', `/bookings/${bookingId}/start`).expect(200);
    const e = await sessionEvent;
    expect(e).toMatchObject({ bookingId, status: 'ACTIVE', branchId: A.branchId });
    expect(e.userId).toBeUndefined();
    expect(await customerEvent).toMatchObject({ bookingId, status: 'ACTIVE' });
    await new Promise((r) => setTimeout(r, 300));
    expect(otherGot).toBe(false);
    for (const s of [staff, cust, other]) s.disconnect();
  });
});

describe('tenant isolation and permissions (mandatory #1–#3)', () => {
  it('customers, other cafes and branch-restricted staff are kept out', async () => {
    const bill = await db().booking.findFirstOrThrow({ where: { tenantId: A.tenantId, status: 'COMPLETED' } });
    await call(A.host, tok.c1!, 'get', `/api/v1/admin/pos/bill?bookingId=${bill.id}`).expect(401);
    await call(B.host, tok.managerB!, 'get', `/api/v1/admin/pos/bill?bookingId=${bill.id}`).expect(404);
    await call(A.host, tok.managerB!, 'get', '/api/v1/admin/floor').expect(401);
    await admin('outsider', 'get', `/pos/bill?bookingId=${bill.id}`).expect(404);
    await admin('outsider', 'get', '/floor').expect(404);
    await admin('staff', 'get', `/reports/day-close`).expect(403);
    await admin('staff', 'put', '/floor/layout', { positions: [{ stationId: A.stationIds[0], x: 1, y: 1 }] }).expect(403);
    await admin('manager', 'put', '/floor/layout', { positions: [{ stationId: A.stationIds[0], x: 2, y: 3 }] }).expect(200);
    const bStation = await db().station.findFirstOrThrow({ where: { tenantId: B.tenantId } });
    await admin('manager', 'put', '/floor/layout', { positions: [{ stationId: bStation.id, x: 1, y: 1 }] }).expect(404);
    const inv = await db().taxInvoice.findFirstOrThrow({ where: { tenantId: A.tenantId } });
    await call(B.host, tok.managerB!, 'get', `/api/v1/admin/invoices/${inv.id}/pdf`).expect(404);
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

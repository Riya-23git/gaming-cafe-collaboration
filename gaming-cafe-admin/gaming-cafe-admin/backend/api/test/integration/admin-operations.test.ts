/**
 * Admin panel completion, end to end against MariaDB + Redis: the front-office booking and payment workflows
 * (tests A–J of the brief), separate booking / payment status, duplicate-payment guards, refunds, role-based
 * access for the new roles, attendance, and dashboard / report figures that must equal the ledger.
 */
import { addDaysIso, localIsoDate } from '@gcs/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { invalidateTenantCache } from '../../src/tenancy/resolver.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
const TZ = 'Asia/Kolkata';
let A: TenantFixture;
let B: TenantFixture;
let stopWorkers: () => Promise<void>;
const tok: Record<string, string> = {};
const staffId: Record<string, string> = {};
let keyN = 0;
const key = () => `adm-key-${Date.now()}-${keyN++}`;
const today = () => localIsoDate(new Date(), TZ);
const day = (n: number) => addDaysIso(today(), n);

type Method = 'get' | 'post' | 'put';
const call = (host: string, token: string, method: Method, path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](path).set('Host', host).set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
const admin = (who: string, method: Method, path: string, body?: object, headers?: Record<string, string>) => call(who === 'managerB' ? B.host : A.host, tok[who]!, method, `/api/v1/admin${path}`, body, headers);
const db = () => basePrisma();
const slot = (station: number, date: string, startMinute: number, durationMinutes = 60) => ({ stationId: A.stationIds[station], date, startMinute, durationMinutes, players: 1 });
const office = (who: string, body: object) => admin(who, 'post', '/bookings', body, { 'Idempotency-Key': key() });
const pay = (who: string, bookingId: string, payments: object[]) => admin(who, 'post', '/pos/bill/pay', { target: { bookingId }, payments }, { 'Idempotency-Key': key() });
const booking = async (id: string) => (await admin('manager', 'get', `/bookings/${id}`).expect(200)).body.data;

beforeEach(async () => {
  const keys = await redis().keys('*:rl:*');
  if (keys.length) await redis().del(...keys);
});

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('admopsa', { stationCount: 4 });
  B = await createTenantFixture('admopsb');
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  // Online bookings are created without an advance (pay at the cafe), like the live cafe.
  await db().tenant.update({ where: { id: A.tenantId }, data: { advancePaymentPercent: 0 } });
  await invalidateTenantCache(A.tenantId);
  for (const [who, phone, role, tenant] of [
    ['owner', '+919700000300', 'OWNER', 'A'],
    ['manager', '+919700000301', 'MANAGER', 'A'],
    ['reception', '+919700000302', 'RECEPTIONIST', 'A'],
    ['gamer', '+919700000303', 'GAMING_STAFF', 'A'],
    ['managerB', '+919700000304', 'MANAGER', 'B'],
  ] as const) {
    const s = await addStaff(tenant === 'A' ? A.tenantId : B.tenantId, phone, role);
    await db().user.update({ where: { id: s.userId }, data: { name: `Test ${who}` } });
    staffId[who] = s.staffId;
  }
  await db().staff.updateMany({ data: { allBranches: true } });
  stopWorkers = startMessagingWorkers();
  for (const [who, phone, host] of [
    ['owner', '+919700000300', 'A'],
    ['manager', '+919700000301', 'A'],
    ['reception', '+919700000302', 'A'],
    ['gamer', '+919700000303', 'A'],
    ['managerB', '+919700000304', 'B'],
  ] as const) {
    const r = await otpLogin(app, host === 'A' ? A.host : B.host, phone, '/api/v1/admin/auth');
    expect(r.res.status).toBe(200);
    tok[who] = r.res.body.data.accessToken;
  }
  const c = await otpLogin(app, A.host, '+919800000401', '/api/v1/auth');
  tok.customer = c.res.body.data.accessToken;
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

let cashBookingId: string;
let onlineBookingId: string;

describe('A. office booking paid in cash', () => {
  it('cash without an open shift opens the collector’s drawer automatically; the booking is confirmed and paid', async () => {
    const body = { ...slot(0, day(1), 600), customerPhone: '+919800000501', customerName: 'Ravi', payments: [{ method: 'CASH', amount: '150.00', tendered: '200.00' }] };
    expect(await db().staffShift.count({ where: { tenantId: A.tenantId, staffId: staffId.reception!, status: 'OPEN' } })).toBe(0);
    const r = await office('reception', body).expect(201);
    const shift = await db().staffShift.findFirstOrThrow({ where: { tenantId: A.tenantId, staffId: staffId.reception!, status: 'OPEN' } });
    expect(shift.openingCash.toFixed(2)).toBe('0.00');
    expect(shift.notes).toMatch(/automatically/);
    expect(await db().cashTransaction.count({ where: { shiftId: shift.id, type: 'SALE' } })).toBe(1); // the cash is in that drawer
    expect(r.body.data).toMatchObject({ status: 'CONFIRMED', total: '150.00', collected: '150.00', change: '50.00', paymentError: null });
    expect(r.body.data.bookings[0]).toMatchObject({ paymentStatus: 'PAID', outstanding: '0.00' });
    cashBookingId = r.body.data.id;

    const b = await booking(cashBookingId);
    expect(b).toMatchObject({ status: 'CONFIRMED', source: 'ADMIN', paymentStatus: 'PAID', amountPaid: '150.00' });
    expect(b.payments).toHaveLength(1);
    expect(b.payments[0]).toMatchObject({ method: 'CASH', provider: 'MANUAL', status: 'CAPTURED', receivedById: staffId.reception, receivedByName: expect.any(String) });
    expect(await db().cashTransaction.count({ where: { paymentId: b.payments[0].id, type: 'SALE' } })).toBe(1);

    const pdf = await admin('reception', 'get', `/bookings/${cashBookingId}/receipt`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const log = await db().auditLog.findFirst({ where: { tenantId: A.tenantId, action: 'booking.office_created', entityId: cashBookingId } });
    expect(log?.actorId).toBe(staffId.reception);
  });
});

describe('B. office booking paid by UPI', () => {
  it('records the UTR, refuses a missing or reused reference', async () => {
    const base = { ...slot(1, day(1), 600), customerPhone: '+919800000502', customerName: 'Meena' };
    await office('reception', { ...base, payments: [{ method: 'UPI', amount: '150.00' }] }).expect(422);
    const r = await office('reception', { ...base, payments: [{ method: 'UPI', amount: '150.00', reference: 'utr777001' }] }).expect(201);
    const b = await booking(r.body.data.id);
    expect(b.paymentStatus).toBe('PAID');
    expect(b.payments[0]).toMatchObject({ method: 'UPI', reference: 'UTR777001' });
    const dup = await office('reception', { ...slot(2, day(1), 600), customerPhone: '+919800000503', payments: [{ method: 'UPI', amount: '150.00', reference: 'UTR777001' }] }).expect(409);
    expect(dup.body.error.message).toMatch(/already recorded/);
    expect(await db().booking.count({ where: { tenantId: A.tenantId, stationId: A.stationIds[2] } })).toBe(0);
  });

  it('bank transfer is its own method', async () => {
    const r = await office('reception', { ...slot(3, day(1), 600), customerPhone: '+919800000504', payments: [{ method: 'BANK_TRANSFER', amount: '150.00', reference: 'NEFT-9911' }] }).expect(201);
    expect((await booking(r.body.data.id)).payments[0]).toMatchObject({ method: 'BANK_TRANSFER', reference: 'NEFT-9911' });
  });
});

describe('C–E. online booking without payment, then collected at the office', () => {
  it('C: the customer’s online booking is confirmed but unpaid (no payment row)', async () => {
    const r = await call(A.host, tok.customer!, 'post', '/api/v1/me/bookings', slot(0, day(2), 720)).expect(201);
    onlineBookingId = r.body.data.id;
    const b = await booking(onlineBookingId);
    expect(b).toMatchObject({ status: 'CONFIRMED', source: 'ONLINE', amountPaid: '0.00', paymentStatus: 'UNPAID', outstanding: '150.00' });
    expect(b.payments).toHaveLength(0);
  });

  it('D: it shows as unpaid in the list, pending collection and the dashboard', async () => {
    const list = await admin('reception', 'get', '/bookings?paymentStatus=UNPAID').expect(200);
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(onlineBookingId);
    const paid = await admin('reception', 'get', '/bookings?paymentStatus=PAID').expect(200);
    expect(paid.body.data.map((x: { id: string }) => x.id)).not.toContain(onlineBookingId);
    const pending = await admin('reception', 'get', '/payments/outstanding?source=ONLINE').expect(200);
    expect(pending.body.data.rows.find((x: { id: string }) => x.id === onlineBookingId)).toMatchObject({ outstanding: '150.00', paymentStatus: 'UNPAID' });
    const dash = await admin('reception', 'get', `/dashboard/overview?from=${day(2)}&to=${day(2)}`).expect(200);
    expect(dash.body.data.cards.pendingPayments.count).toBeGreaterThanOrEqual(1);
    expect(dash.body.data.cards.onlineBookings).toBe(1);
    expect(dash.body.data.cards.revenue).toBeNull(); // receptionists do not see money totals
  });

  it('E: the office collects it; the collector, method and reference are recorded', async () => {
    const r = await pay('reception', onlineBookingId, [{ method: 'UPI', amount: '150.00', reference: 'UTR-ONL-1' }]).expect(200);
    expect(r.body.data.collected).toBe('150.00');
    const b = await booking(onlineBookingId);
    expect(b).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PAID', outstanding: '0.00' });
    expect(b.payments[0]).toMatchObject({ method: 'UPI', receivedById: staffId.reception, reference: 'UTR-ONL-1' });
    // Nothing left to collect: a second collection is refused (no double payment).
    await pay('reception', onlineBookingId, [{ method: 'CASH', amount: '1.00' }]).expect(409);
  });
});

describe('F. advance now, balance later', () => {
  it('keeps both transactions and moves Unpaid → Partially paid → Paid', async () => {
    const r = await office('reception', { ...slot(1, day(3), 600, 120), customerPhone: '+919800000505', payments: [{ method: 'CASH', amount: '100.00' }] }).expect(201);
    const id = r.body.data.id;
    expect(r.body.data.bookings[0]).toMatchObject({ total: '300.00', paid: '100.00', outstanding: '200.00', paymentStatus: 'PARTIALLY_PAID' });
    await pay('reception', id, [{ method: 'CARD', amount: '250.00', reference: 'SLIP1' }]).expect(422); // overpayment refused
    await pay('reception', id, [{ method: 'CARD', amount: '200.00', reference: 'SLIP1' }]).expect(200);
    const b = await booking(id);
    expect(b.paymentStatus).toBe('PAID');
    expect(b.payments.map((p: { method: string; amount: string }) => `${p.method}:${p.amount}`)).toEqual(['CASH:100.00', 'CARD:200.00']);
  });

  it('a group booking spreads the payment over the stations', async () => {
    const r = await office('reception', { ...slot(2, day(3), 600), extraStationIds: [A.stationIds[3]], customerPhone: '+919800000506', payments: [{ method: 'CASH', amount: '200.00' }] }).expect(201);
    expect(r.body.data.bookings).toHaveLength(2);
    expect(r.body.data.bookings.map((x: { paymentStatus: string }) => x.paymentStatus)).toEqual(['PAID', 'PARTIALLY_PAID']);
    expect(r.body.data.total).toBe('300.00');
  });
});

describe('G. cancellation with refund', () => {
  it('only staff with refund permission can refund; the refund is a separate ledger row', async () => {
    const denied = await admin('reception', 'post', `/bookings/${cashBookingId}/cancel`, { reason: 'Customer asked', refundAmount: '150.00' }).expect(403);
    expect(denied.body.error.message).toMatch(/refund/);
    await admin('manager', 'post', '/shifts', { branchId: A.branchId, openingCash: '500.00' }).expect(201);
    await admin('manager', 'post', `/bookings/${cashBookingId}/cancel`, { reason: 'Customer asked', refundAmount: '150.00' }).expect(200);
    const b = await booking(cashBookingId);
    expect(b).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED', amountPaid: '150.00', amountRefunded: '150.00' });
    expect(b.payments).toHaveLength(1); // the original payment is kept, not overwritten
    expect(b.refunds[0]).toMatchObject({ amount: '150.00', status: 'PROCESSED', initiatedById: staffId.manager });
    const refunds = await admin('manager', 'get', '/refunds').expect(200);
    expect(refunds.body.data[0]).toMatchObject({ amount: '150.00', initiatedBy: expect.any(String) });
  });
});

describe('H. roles and tenant isolation', () => {
  it('gaming staff run the floor but cannot book or take money', async () => {
    await admin('gamer', 'get', '/floor').expect(200);
    await admin('gamer', 'get', '/bookings').expect(200);
    await office('gamer', { ...slot(0, day(4), 600), customerPhone: '+919800000507' }).expect(403);
    await pay('gamer', onlineBookingId, [{ method: 'CASH', amount: '1.00' }]).expect(403);
    await admin('gamer', 'get', '/dashboard/overview').expect(200);
  });

  it('receptionists cannot see finance reports, manage staff or exceed the discount limit', async () => {
    await admin('reception', 'get', `/reports/collections?from=${today()}&to=${today()}`).expect(403);
    await admin('reception', 'get', '/staff').expect(403);
    await admin('reception', 'get', '/attendance?from=2026-01-01&to=2026-01-31').expect(403);
    const r = await office('reception', { ...slot(0, day(4), 600), customerPhone: '+919800000508', discount: { type: 'PERCENT', value: '50', reason: 'Friend of owner' } }).expect(403);
    expect(r.body.error.message).toMatch(/Discounts above 10%/);
    const ok = await office('reception', { ...slot(0, day(4), 600), customerPhone: '+919800000508', discount: { type: 'PERCENT', value: '10', reason: 'Regular' } }).expect(201);
    expect(ok.body.data.total).toBe('135.00');
  });

  it('another cafe sees none of it', async () => {
    await admin('managerB', 'get', `/bookings/${onlineBookingId}`).expect(404);
    await admin('managerB', 'get', `/bookings/${onlineBookingId}/receipt`).expect(404);
    const list = await admin('managerB', 'get', '/payments/outstanding').expect(200);
    expect(list.body.data.count).toBe(0);
    await call(B.host, tok.managerB!, 'post', '/api/v1/admin/pos/bill/pay', { target: { bookingId: onlineBookingId }, payments: [{ method: 'CARD', amount: '1.00' }] }, { 'Idempotency-Key': key() }).expect(404);
  });
});

describe('I. no double booking', () => {
  it('the same station and slot cannot be booked twice, and a failed group leaves nothing behind', async () => {
    const r = await office('manager', { ...slot(0, day(2), 720), customerPhone: '+919800000509' }).expect(409);
    expect(r.body.error.message).toMatch(/Already booked/);
    const live = () => db().booking.count({ where: { tenantId: A.tenantId, status: { not: 'CANCELLED' } } });
    const before = await live();
    await office('manager', { ...slot(1, day(2), 720), extraStationIds: [A.stationIds[0]], customerPhone: '+919800000509' }).expect(409);
    expect(await live()).toBe(before);
    // Concurrent office bookings for one slot: exactly one wins.
    const results = await Promise.all([1, 2, 3].map((i) => office('manager', { ...slot(3, day(5), 600), customerPhone: `+91980000051${i}` })));
    expect(results.filter((x) => x.status === 201)).toHaveLength(1);
  });
});

describe('J. dashboard and reports equal the ledger', () => {
  it('collections, refunds and per-staff totals come from the payment rows', async () => {
    const report = (await admin('owner', 'get', `/reports/collections?from=${today()}&to=${today()}`).expect(200)).body.data;
    const rows = await db().payment.findMany({ where: { tenantId: A.tenantId, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, select: { amount: true, method: true, receivedById: true } });
    const total = rows.reduce((s, p) => s + Number(p.amount), 0);
    expect(Number(report.totals.collected)).toBe(total);
    expect(report.totals.refunded).toBe('150.00');
    expect(Number(report.totals.net)).toBe(total - 150);
    expect(report.totals.transactions).toBe(rows.length);
    for (const m of report.byMethod) expect(Number(m.amount)).toBe(rows.filter((p) => p.method === m.method).reduce((s, p) => s + Number(p.amount), 0));
    const rec = report.byStaff.find((s: { staffId: string }) => s.staffId === staffId.reception);
    expect(Number(rec.amount)).toBe(rows.filter((p) => p.receivedById === staffId.reception).reduce((s, p) => s + Number(p.amount), 0));
    expect(report.bySource.find((s: { source: string }) => s.source === 'ONLINE')).toBeTruthy();

    const dash = (await admin('owner', 'get', `/dashboard/overview?from=${today()}&to=${today()}`).expect(200)).body.data;
    expect(dash.cards.revenue).toMatchObject({ collected: report.totals.collected, refunded: '150.00', net: report.totals.net });
    expect(dash.cards.advanceCollected.amount).toBe(report.totals.collected); // every payment so far is for a future slot

    for (const format of ['xlsx', 'csv', 'pdf']) await admin('owner', 'get', `/reports/collections?from=${today()}&to=${today()}&format=${format}`).expect(200);
  });
});

describe('attendance', () => {
  it('self check-in / check-out, late tracking and manager corrections are recorded and audited', async () => {
    await db().staff.update({ where: { id: staffId.gamer! }, data: { shiftStartMinute: 0 } }); // any time today is late
    const r = await admin('gamer', 'post', '/attendance/me/check-in', {}).expect(201);
    expect(r.body.data.lateMinutes).toBeGreaterThanOrEqual(0);
    await admin('gamer', 'post', '/attendance/me/check-in', {}).expect(409);
    const out = await admin('gamer', 'post', '/attendance/me/check-out', {}).expect(200);
    expect(out.body.data.clockOut).toBeTruthy();
    const mine = await admin('gamer', 'get', '/attendance/me').expect(200);
    expect(mine.body.data.current.clockOut).toBeTruthy();

    await admin('manager', 'put', '/attendance', { staffId: staffId.reception, branchId: A.branchId, date: day(-1), status: 'PRESENT', clockIn: '09:00', clockOut: '17:30' }).expect(200);
    await admin('manager', 'put', '/attendance', { staffId: staffId.reception, branchId: A.branchId, date: day(1), status: 'ABSENT' }).expect(422);
    const rep = await admin('manager', 'get', `/attendance?from=${day(-1)}&to=${today()}`).expect(200);
    const row = rep.body.data.rows.find((x: { staffId: string; date: string }) => x.staffId === staffId.reception && x.date === day(-1));
    expect(row).toMatchObject({ workedMinutes: 510, clockIn: '09:00', clockOut: '17:30', manual: true });
    expect(await db().auditLog.count({ where: { tenantId: A.tenantId, action: { startsWith: 'attendance.' } } })).toBeGreaterThanOrEqual(3);
    await admin('managerB', 'put', '/attendance', { staffId: staffId.reception, branchId: B.branchId, date: day(-1), status: 'ABSENT' }).expect(404);
  });
});

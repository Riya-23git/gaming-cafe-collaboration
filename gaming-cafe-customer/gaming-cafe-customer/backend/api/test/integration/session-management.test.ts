/**
 * Real-time booking session management against a real MariaDB + Redis: the 15-minute reminder (once, never for
 * cancelled bookings), admin-only START SESSION (no double start), the shared countdown, time up → END /
 * CONTINUE, extensions that wait for staff to start them (no double billing, original duration kept), the
 * completion summary (never marked paid by itself), pop-up alerts over Socket.IO, tenant isolation.
 * Endpoints use the real clock, so tests move a booking or session in time by editing its timestamps.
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
import { attachRealtime, REALTIME_PATH } from '../../src/realtime/server.js';
import { route } from '../../src/realtime/bus.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
const TZ = 'Asia/Kolkata';
let A: TenantFixture;
let B: TenantFixture;
let httpServer: Server;
let realtime: ReturnType<typeof attachRealtime>;
let port: number;
let stopWorkers: () => Promise<void>;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let keyN = 0;
const key = () => `sm-key-${Date.now()}-${keyN++}`;

type Method = 'get' | 'post';
const call = (host: string, token: string, method: Method, path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](path).set('Host', host).set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
const admin = (who: string, method: Method, path: string, body?: object) => call(A.host, tok[who]!, method, `/api/v1/admin${path}`, body);
const me = (who: string, method: Method, path: string, body?: object, headers?: Record<string, string>) => call(A.host, tok[who]!, method, `/api/v1/me${path}`, body, headers);
const db = () => basePrisma();

interface View { bookingId: string; sessionId: string | null; phase: string; endsAt: string | null; remainingSeconds: number | null; originalMinutes: number; extensionMinutes: number; total: string; paymentStatus: string; pendingExtension: { id: string; minutes: number; amount: string } | null; canStart: boolean; canStartExtension: boolean; canEnd?: boolean; canExtend?: boolean }
interface AlertRow { id: string; kind: string; title: string; body: string; bookingId: string; data: Record<string, unknown> }
const board = async () => (await admin('manager', 'get', '/live-sessions').expect(200)).body.data as { serverTime: string; sessions: View[]; alerts: AlertRow[] };
const mine = async (who = 'c1') => (await me(who, 'get', '/live-session').expect(200)).body.data as { serverTime: string; sessions: View[]; alerts: AlertRow[] };
const viewOf = (xs: View[], bookingId: string) => xs.find((s) => s.bookingId === bookingId);

/** A confirmed booking for customer c1 covering "now" (current 30-minute slot). */
async function bookingNow(stationIdx: number, minutes = 60, phone = '+919800000001') {
  const local = zonedParts(new Date(), TZ);
  const startMinute = local.minuteOfDay - (local.minuteOfDay % 30);
  const r = await admin('manager', 'post', '/bookings', { customerPhone: phone, customerName: 'Asha', stationId: A.stationIds[stationIdx], date: localIsoDate(new Date(), TZ), startMinute, durationMinutes: minutes, players: 1 }).expect(201);
  return r.body.data.id as string;
}
/** A confirmed booking tomorrow, then moved so it starts `inMinutes` from now (for the 15-minute reminder). */
async function bookingStartingIn(stationIdx: number, inMinutes: number, phone = '+919800000001') {
  const r = await admin('manager', 'post', '/bookings', { customerPhone: phone, customerName: 'Asha', stationId: A.stationIds[stationIdx], date: addDaysIso(localIsoDate(new Date(), TZ), 1), startMinute: 600, durationMinutes: 60, players: 1 }).expect(201);
  const id = r.body.data.id as string;
  const startAt = addMinutes(new Date(), inMinutes);
  await db().booking.update({ where: { id }, data: { startAt, endAt: addMinutes(startAt, 60) } });
  return id;
}
async function clearFloor() {
  await db().gameSession.updateMany({ where: { tenantId: A.tenantId, status: { in: ['ACTIVE', 'PAUSED'] } }, data: { status: 'ENDED', runningStationId: null, endedAt: new Date() } });
  await db().booking.updateMany({ where: { tenantId: A.tenantId, status: { in: ['IN_PROGRESS', 'CHECKED_IN', 'CONFIRMED', 'HELD', 'PENDING_PAYMENT'] } }, data: { status: 'CANCELLED' } });
  await db().bookingSlot.deleteMany({ where: { tenantId: A.tenantId } });
}
/** Moves a running session's end into the past (its countdown reached zero). */
const expire = (sessionId: string) => db().gameSession.update({ where: { id: sessionId }, data: { scheduledEndAt: addMinutes(new Date(), -0.1) } });

beforeEach(async () => {
  const keys = await redis().keys('*:rl:*');
  if (keys.length) await redis().del(...keys);
});

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('sessa', { stationCount: 4 });
  B = await createTenantFixture('sessb');
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  await db().tenant.updateMany({ data: { allowExtensions: true, maxExtensionMinutes: 240, maxBookingMinutes: 720 } });
  await addStaff(A.tenantId, '+919700000301', 'MANAGER');
  await addStaff(B.tenantId, '+919700000302', 'MANAGER');
  await db().staff.updateMany({ data: { allBranches: true } });
  stopWorkers = startMessagingWorkers();
  for (const [who, phone, host, base] of [
    ['c1', '+919800000001', A.host, '/api/v1/auth'],
    ['c2', '+919800000002', A.host, '/api/v1/auth'],
    ['manager', '+919700000301', A.host, '/api/v1/admin/auth'],
    ['managerB', '+919700000302', B.host, '/api/v1/admin/auth'],
  ] as const) {
    const r = (await otpLogin(app, host, phone, base)).res.body.data;
    tok[who] = r.accessToken;
    uid[who] = r.profile.id ?? r.profile.userId;
  }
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
  await disconnectPrisma();
  await disconnectRedis();
});

describe('15-minute reminder', () => {
  it('alerts the customer and the staff once, with booking details (scenarios 1, 2, 12)', async () => {
    await clearFloor();
    const id = await bookingStartingIn(0, 12);
    const b = await board();
    expect(viewOf(b.sessions, id)?.phase).toBe('REMINDER_SENT');
    const staffAlert = b.alerts.find((a) => a.bookingId === id && a.kind === 'REMINDER')!;
    expect(staffAlert.title).toBe('Upcoming Booking!');
    expect(staffAlert.body).toMatch(/^Customer Asha has a gaming session starting in/);
    expect(staffAlert.data).toMatchObject({ customerName: 'Asha', bookingNumber: expect.any(String), stationName: expect.any(String) });
    const c = await mine();
    const customerAlert = c.alerts.find((a) => a.bookingId === id && a.kind === 'REMINDER')!;
    expect(customerAlert.body).toMatch(/Your gaming session will start in \d+ minutes?\. Please get ready!/);

    // Refreshing, the sweep and a second screen never duplicate it.
    await board();
    await mine();
    await runBookingMaintenance();
    expect(await db().sessionAlert.count({ where: { bookingId: id, kind: 'REMINDER' } })).toBe(2);
    expect((await db().booking.findUniqueOrThrow({ where: { id } })).sessionReminderAt).toBeTruthy();

    // Closing it marks it seen (for that audience only).
    await me('c1', 'post', `/session-alerts/${customerAlert.id}/seen`).expect(200);
    expect((await mine()).alerts.some((a) => a.id === customerAlert.id)).toBe(false);
    expect((await board()).alerts.some((a) => a.id === staffAlert.id)).toBe(true);
    // Another customer cannot close it.
    await me('c2', 'post', `/session-alerts/${staffAlert.id}/seen`).expect(404);
    await me('c1', 'post', `/session-alerts/${staffAlert.id}/seen`).expect(404); // a staff alert is not the customer's
  });

  it('is sent by the maintenance sweep too, and never for a cancelled booking', async () => {
    await clearFloor();
    const live = await bookingStartingIn(1, 10);
    const cancelled = await bookingStartingIn(2, 10);
    await admin('manager', 'post', `/bookings/${cancelled}/cancel`, { reason: 'Customer called to cancel' }).expect(200);
    const r = await runBookingMaintenance();
    expect(r.sessionReminders).toBeGreaterThanOrEqual(1);
    expect(await db().sessionAlert.count({ where: { bookingId: live, kind: 'REMINDER' } })).toBe(2);
    expect(await db().sessionAlert.count({ where: { bookingId: cancelled } })).toBe(0);
    expect(viewOf((await board()).sessions, cancelled)).toBeUndefined();
  });
});

describe('start, countdown, time up, continue, end', () => {
  let bookingId: string;
  let sessionId: string;

  it('only staff start the session; a second start is refused (scenarios 3, 13, 14)', async () => {
    await clearFloor();
    bookingId = await bookingNow(0);
    expect(viewOf((await board()).sessions, bookingId)).toMatchObject({ canStart: true });
    // A customer token is not accepted on the admin API, and the customer API has no start endpoint.
    await call(A.host, tok.c1!, 'post', `/api/v1/admin/bookings/${bookingId}/start`).expect(401);
    await me('c1', 'post', `/bookings/${bookingId}/start`).expect(404);

    const [first, second] = await Promise.all([admin('manager', 'post', `/bookings/${bookingId}/start`), admin('manager', 'post', `/bookings/${bookingId}/start`)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(await db().gameSession.count({ where: { bookingId } })).toBe(1);
    const s = await db().gameSession.findFirstOrThrow({ where: { bookingId } });
    sessionId = s.id;
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(b.status).toBe('IN_PROGRESS');
    expect(b.originalDurationMinutes).toBe(60);
    expect(s.startedAt).toBeTruthy();
  });

  it('both dashboards count down to the same end, from the database (scenarios 4, 5, 6)', async () => {
    const [staffView, custView] = [viewOf((await board()).sessions, bookingId)!, viewOf((await mine()).sessions, bookingId)!];
    expect(staffView.phase).toBe('IN_PROGRESS');
    expect(custView.phase).toBe('IN_PROGRESS');
    expect(custView.endsAt).toBe(staffView.endsAt);
    const s = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(staffView.endsAt).toBe(s.scheduledEndAt.toISOString());
    expect(staffView.remainingSeconds).toBeGreaterThan(0);
    // The customer was told it started.
    const started = (await mine()).alerts.find((a) => a.bookingId === bookingId && a.kind === 'STARTED');
    expect(started?.title).toBe('Your Gaming Session Has Started!');
    // Customers cannot end or extend before their time is over.
    await me('c1', 'post', `/sessions/${sessionId}/end`).expect(409);
    await me('c1', 'post', `/sessions/${sessionId}/extensions`, { minutes: 60 }).expect(409);
  });

  it('time up: the customer is asked to end or continue, once (scenario 7)', async () => {
    await expire(sessionId);
    const c = await mine();
    expect(viewOf(c.sessions, bookingId)).toMatchObject({ phase: 'TIME_UP', canEnd: true, canExtend: true, remainingSeconds: 0 });
    expect(c.alerts.find((a) => a.kind === 'TIME_UP' && a.bookingId === bookingId)?.title).toBe('Your Gaming Session Has Ended!');
    await mine();
    await board();
    await runBookingMaintenance();
    expect(await db().sessionAlert.count({ where: { sessionId, kind: 'TIME_UP' } })).toBe(2);
    expect((await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } })).timeUpAt).toBeTruthy();
  });

  it('continue: priced options, then the extra time is billed once and waits for staff (scenarios 9, 10, 15)', async () => {
    const before = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    const opts = (await me('c1', 'get', `/sessions/${sessionId}/extension-options`).expect(200)).body.data.options as Array<{ minutes: number; amount: string; available: boolean }>;
    const hour = opts.find((o) => o.minutes === 60)!;
    expect(hour.available).toBe(true);
    expect(Number(hour.amount)).toBeGreaterThan(0);

    const k = key();
    const r = await me('c1', 'post', `/sessions/${sessionId}/extensions`, { minutes: 60 }, { 'Idempotency-Key': k }).expect(201);
    expect(r.body.data).toMatchObject({ status: 'REQUESTED', minutes: 60, amount: hour.amount });
    // Same request again (double tap / retry) replays; a new request is refused while one is waiting.
    await me('c1', 'post', `/sessions/${sessionId}/extensions`, { minutes: 60 }, { 'Idempotency-Key': k }).expect(201);
    await me('c1', 'post', `/sessions/${sessionId}/extensions`, { minutes: 30 }, { 'Idempotency-Key': key() }).expect(409);
    expect(await db().sessionExtension.count({ where: { sessionId } })).toBe(1);

    const after = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(Number(after.total)).toBeCloseTo(Number(before.total) + Number(hour.amount), 2);
    expect(after.durationMinutes).toBe(before.durationMinutes + 60);
    expect(after.originalDurationMinutes).toBe(60); // history kept, never overwritten
    expect(after.amountPaid.toFixed(2)).toBe('0.00'); // never marked paid by itself

    // No automatic restart: the countdown stays at its old end until staff press START SESSION.
    const s = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(s.status).toBe('ACTIVE');
    expect(s.scheduledEndAt.getTime()).toBeLessThan(Date.now());
    const v = viewOf((await board()).sessions, bookingId)!;
    expect(v).toMatchObject({ phase: 'EXTENSION_REQUESTED', canStartExtension: true, pendingExtension: { minutes: 60 } });
    const staffAlert = (await board()).alerts.find((a) => a.kind === 'EXTENSION_REQUESTED' && a.bookingId === bookingId)!;
    expect(staffAlert.body).toMatch(/^Customer Asha requested an additional 60 minutes/);
    expect(staffAlert.data).toMatchObject({ originalMinutes: 60, minutes: 60, amount: hour.amount });
    const custAlert = (await mine()).alerts.find((a) => a.kind === 'EXTENSION_REQUESTED' && a.bookingId === bookingId)!;
    expect(custAlert.body).toMatch(/Please wait for the admin to start your extended session/);
    // Customers cannot start it.
    await call(A.host, tok.c1!, 'post', `/api/v1/admin/sessions/${sessionId}/start-extension`).expect(401);
  });

  it('staff START SESSION restarts the countdown with the extra time, once (scenarios 11, 13)', async () => {
    const t0 = Date.now();
    const [a, b] = await Promise.all([admin('manager', 'post', `/sessions/${sessionId}/start-extension`), admin('manager', 'post', `/sessions/${sessionId}/start-extension`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const s = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(s.timeUpAt).toBeNull();
    // Counted from when staff started it (the waiting time is free).
    expect(s.scheduledEndAt.getTime()).toBeGreaterThanOrEqual(t0 + 59 * 60_000);
    expect(s.scheduledEndAt.getTime()).toBeLessThanOrEqual(Date.now() + 60 * 60_000 + 1000);
    const ext = await db().sessionExtension.findFirstOrThrow({ where: { sessionId } });
    expect(ext).toMatchObject({ status: 'APPROVED', pendingKey: null });
    const [sv, cv] = [viewOf((await board()).sessions, bookingId)!, viewOf((await mine()).sessions, bookingId)!];
    expect(sv.phase).toBe('EXTENSION_APPROVED');
    expect(cv.endsAt).toBe(sv.endsAt);
    expect(sv).toMatchObject({ originalMinutes: 60, extensionMinutes: 60 });
    expect((await mine()).alerts.some((x) => x.kind === 'EXTENSION_STARTED' && x.bookingId === bookingId)).toBe(true);
  });

  it('end: completed with played time and the final amount; payment stays unpaid (scenario 8)', async () => {
    await expire(sessionId);
    await mine(); // time up again
    await me('c2', 'post', `/sessions/${sessionId}/end`).expect(404); // not their session
    const r = await me('c1', 'post', `/sessions/${sessionId}/end`).expect(200);
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    const s = await db().gameSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(b.status).toBe('COMPLETED');
    expect(s.status).toBe('ENDED');
    expect(s.endedAt).toBeTruthy();
    expect(s.playedSeconds).toBeGreaterThanOrEqual(0);
    expect(s.finalAmount?.toFixed(2)).toBe(b.total.toFixed(2));
    expect(r.body.data).toMatchObject({ customerName: 'Asha', originalMinutes: 60, extensionMinutes: 60, finalAmount: b.total.toFixed(2), paymentStatus: 'UNPAID', due: b.total.toFixed(2) });
    expect(b.amountPaid.toFixed(2)).toBe('0.00');
    const done = (await board()).alerts.find((a) => a.kind === 'COMPLETED' && a.bookingId === bookingId);
    expect(done?.title).toBe('Session completed');
    expect((await mine()).alerts.find((a) => a.kind === 'COMPLETED' && a.bookingId === bookingId)?.title).toBe('Gaming Session Completed Successfully!');
    expect(viewOf((await board()).sessions, bookingId)?.phase).toBe('COMPLETED');
    await me('c1', 'post', `/sessions/${sessionId}/end`).expect(409);
  });
});

describe('extension edge cases', () => {
  it('ending while extra time is waiting takes it off the bill again', async () => {
    await clearFloor();
    const bookingId = await bookingNow(1);
    await admin('manager', 'post', `/bookings/${bookingId}/start`).expect(200);
    const s = await db().gameSession.findFirstOrThrow({ where: { bookingId } });
    const before = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    await expire(s.id);
    await me('c1', 'post', `/sessions/${s.id}/extensions`, { minutes: 30 }).expect(201);
    // The customer chose to continue, so they cannot end it themselves now; staff can.
    await me('c1', 'post', `/sessions/${s.id}/end`).expect(409);
    await admin('manager', 'post', `/sessions/${s.id}/end`, { waiveOvertime: false }).expect(200);
    const after = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(after.total.toFixed(2)).toBe(before.total.toFixed(2));
    expect(after.endAt.getTime()).toBe(before.endAt.getTime());
    expect((await db().sessionExtension.findFirstOrThrow({ where: { sessionId: s.id } })).status).toBe('CANCELLED');
    expect(await db().bookingSlot.count({ where: { bookingId, slotStart: { gte: before.endAt } } })).toBe(0);
  });

  it('staff can cancel a waiting extension; the next booking blocks extra time it would overlap', async () => {
    await clearFloor();
    const bookingId = await bookingNow(2, 60);
    await admin('manager', 'post', `/bookings/${bookingId}/start`).expect(200);
    const s = await db().gameSession.findFirstOrThrow({ where: { bookingId } });
    await expire(s.id);
    await me('c1', 'post', `/sessions/${s.id}/extensions`, { minutes: 30 }).expect(201);
    await admin('manager', 'post', `/sessions/${s.id}/extensions/cancel`, { reason: 'Customer left' }).expect(200);
    await admin('manager', 'post', `/sessions/${s.id}/extensions/cancel`, { reason: 'Again' }).expect(409);
    expect(viewOf((await mine()).sessions, bookingId)?.phase).toBe('TIME_UP');

    // Another customer booked the station right after: that much extra time is not offered.
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    const local = zonedParts(b.endAt, TZ);
    await admin('manager', 'post', '/bookings', { customerPhone: '+919800000002', customerName: 'Ravi', stationId: A.stationIds[2], date: localIsoDate(b.endAt, TZ), startMinute: local.minuteOfDay, durationMinutes: 60, players: 1 }).expect(201);
    const opts = (await me('c1', 'get', `/sessions/${s.id}/extension-options`).expect(200)).body.data.options as Array<{ minutes: number; available: boolean }>;
    expect(opts.every((o) => !o.available)).toBe(true);
    await me('c1', 'post', `/sessions/${s.id}/extensions`, { minutes: 30 }).expect(409);
    expect(await db().sessionExtension.count({ where: { sessionId: s.id, status: 'REQUESTED' } })).toBe(0);
  });
});

describe('isolation and real-time', () => {
  it('another cafe sees nothing; customers see only their own sessions', async () => {
    const other = (await call(B.host, tok.managerB!, 'get', '/api/v1/admin/live-sessions').expect(200)).body.data;
    expect(other.sessions).toEqual([]);
    expect(other.alerts).toEqual([]);
    expect((await mine('c2')).sessions.every((s) => s.bookingId !== undefined)).toBe(true);
    const c2Bookings = await db().booking.findMany({ where: { userId: uid.c2 }, select: { id: true } });
    expect((await mine('c2')).sessions.every((s) => c2Bookings.some((b) => b.id === s.bookingId))).toBe(true);
  });

  it('routes staff pop-ups to the branch room only and customer pop-ups to that customer only', () => {
    const base = { type: 'session-alert' as const, branchId: 'br1', bookingId: 'bk1', sessionId: 's1', alertId: 'a1', kind: 'TIME_UP' };
    expect(route({ t: 't1', e: { ...base, audience: 'STAFF', userId: 'u1' } })).toEqual([{ room: 'b:t1:br1', event: 'session-alert', payload: expect.objectContaining({ alertId: 'a1', userId: undefined }) }]);
    expect(route({ t: 't1', e: { ...base, audience: 'CUSTOMER', userId: 'u1' } })).toEqual([{ room: 'u:t1:u1', event: 'session-alert', payload: { bookingId: 'bk1', sessionId: 's1', alertId: 'a1', kind: 'TIME_UP' } }]);
  });

  it('pushes the started alert to the customer and the staff over Socket.IO', async () => {
    await clearFloor();
    const connect = (auth: object) =>
      new Promise<Socket>((resolve, reject) => {
        const s = ioClient(`http://127.0.0.1:${port}`, { path: REALTIME_PATH, transports: ['websocket'], auth, extraHeaders: { Host: A.host }, reconnection: false, forceNew: true });
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
      });
    const staff = await connect({ kind: 'staff', token: tok.manager });
    const cust = await connect({ kind: 'customer', token: tok.c1 });
    const other = await connect({ kind: 'customer', token: tok.c2 });
    const got = (s: Socket) => new Promise<Record<string, unknown>[]>((resolve) => {
      const list: Record<string, unknown>[] = [];
      s.on('session-alert', (p: Record<string, unknown>) => list.push(p));
      setTimeout(() => resolve(list), 2500);
    });
    const [sp, cp, op] = [got(staff), got(cust), got(other)];
    const bookingId = await bookingNow(3);
    await admin('manager', 'post', `/bookings/${bookingId}/start`).expect(200);
    const [s, c, o] = await Promise.all([sp, cp, op]);
    expect(s.some((p) => p.kind === 'STARTED' && p.bookingId === bookingId && p.audience === 'STAFF')).toBe(true);
    expect(c.some((p) => p.kind === 'STARTED' && p.bookingId === bookingId)).toBe(true);
    expect(o).toEqual([]);
    for (const x of [staff, cust, other]) x.disconnect();
  });
});

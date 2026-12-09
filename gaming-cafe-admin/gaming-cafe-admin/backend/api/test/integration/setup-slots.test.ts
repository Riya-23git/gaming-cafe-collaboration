/**
 * Independent multi-setup slot booking: every setup (station) keeps its own date-wise and time-wise slots.
 * Same setup + same date + overlapping time = rejected (with only the genuinely free setups suggested);
 * another setup, another date or a non-overlapping time = allowed. Cancelling frees the slot; simultaneous
 * requests for one slot create exactly one booking; customer and admin bookings block each other.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addDaysIso, localIsoDate } from '@gcs/shared';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { attachRealtime, REALTIME_PATH } from '../../src/realtime/server.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
const TZ = 'Asia/Kolkata';
let A: TenantFixture;
let stop: () => Promise<void>;
let httpServer: Server;
let realtime: ReturnType<typeof attachRealtime>;
let port = 0;
const tok: Record<string, string> = {};
const day = (offset: number) => addDaysIso(localIsoDate(new Date(), TZ), offset);
const PM = (h: number, m = 0) => (12 + h) * 60 + m;
const CUSTOMERS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'] as const;

const me = (who: string, method: 'get' | 'post', path: string, body?: object) => {
  const r = request(app)[method](`/api/v1/me${path}`).set('Host', A.host).set('Authorization', `Bearer ${tok[who]}`);
  return body ? r.send(body) : r;
};
const admin = (method: 'get' | 'post', path: string, body?: object) => {
  const r = request(app)[method](`/api/v1/admin${path}`).set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`);
  return body ? r.send(body) : r;
};
const setup = (n: 1 | 2 | 3) => A.stationIds[n - 1]!;
const slot = (n: 1 | 2 | 3, date: string, startMinute: number, durationMinutes = 60) => ({ stationId: setup(n), date, startMinute, durationMinutes, players: 1 });
const book = (who: string, body: object) => me(who, 'post', '/bookings', body);
const adminBook = (body: object, phone = '+919811100001') => admin('post', '/bookings', { ...body, customerPhone: phone, customerName: 'Desk Customer' });
const schedule = async (date: string) =>
  (await request(app).get(`/api/v1/public/schedule?date=${date}`).set('Host', A.host).expect(200)).body.data as { stations: Array<{ id: string; name: string; busy: number[] }> };
const busyOf = async (date: string, n: 1 | 2 | 3) => (await schedule(date)).stations.find((s) => s.id === setup(n))!.busy;

beforeEach(async () => {
  const keys = await redis().keys('*:rl:*');
  if (keys.length) await redis().del(...keys);
});

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('setups', { stationCount: 3 });
  const db = basePrisma();
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '06:00', close: '23:30' }]]));
  await db.branch.updateMany({ where: { tenantId: A.tenantId }, data: { openingHours: hours } });
  for (const [i, id] of A.stationIds.entries()) await db.station.update({ where: { id }, data: { name: `Setup ${i + 1}`, maxPlayers: 4 } });
  await addStaff(A.tenantId, '+919700000201', 'MANAGER');
  await db.staff.updateMany({ where: { tenantId: A.tenantId }, data: { allBranches: true } });
  stop = startMessagingWorkers();
  const logins: Array<[string, string, '/api/v1/auth' | '/api/v1/admin/auth']> = [
    ...CUSTOMERS.map((c, i) => [c, `+91970000030${i}`, '/api/v1/auth'] as [string, string, '/api/v1/auth']),
    ['manager', '+919700000201', '/api/v1/admin/auth'],
  ];
  for (const [who, phone, base] of logins) tok[who] = (await otpLogin(app, A.host, phone, base)).res.body.data.accessToken;
  httpServer = createServer(app);
  realtime = attachRealtime(httpServer);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  port = (httpServer.address() as AddressInfo).port;
});

afterAll(async () => {
  await realtime.close();
  await new Promise((r) => httpServer.close(r));
  await stop();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('independent setups: same setup + same date + overlapping time is rejected', () => {
  const D = () => day(3);

  it('1. Setup 1, 3 PM - 4 PM succeeds', async () => {
    await book('c1', slot(1, D(), PM(3))).expect(201);
    expect(await busyOf(D(), 1)).toEqual([PM(3), PM(3, 15), PM(3, 30), PM(3, 45)]);
  });

  it('2. another customer cannot book Setup 1 at the same date and time; free setups are suggested by name', async () => {
    const r = await book('c2', slot(1, D(), PM(3))).expect(409);
    expect(r.body.error.message).toBe('This time slot is already booked. Please select another setup (Setup 2 or Setup 3).');
    expect(r.body.error.details[0].alternatives.map((a: { id: string }) => a.id)).toEqual([setup(2), setup(3)]);
    expect(await basePrisma().booking.count({ where: { stationId: setup(1), status: { notIn: ['CANCELLED', 'EXPIRED'] } } })).toBe(1);
  });

  it('3. another customer can book Setup 2 at the same date and time', async () => {
    await book('c2', slot(2, D(), PM(3))).expect(201);
  });

  it('9. suggestions list only setups that are actually free (one left → only that one)', async () => {
    const r = await book('c3', slot(1, D(), PM(3))).expect(409);
    expect(r.body.error.message).toBe('This time slot is already booked. Please select another setup (Setup 3).');
    expect(r.body.error.details[0].alternatives.map((a: { name: string }) => a.name)).toEqual(['Setup 3']);
  });

  it('4. Setup 3 at the same time is allowed (booked at the desk by admin)', async () => {
    const r = await adminBook(slot(3, D(), PM(3))).expect(201);
    expect(r.body.data.status).toBe('CONFIRMED');
  });

  it('no setup free → "No other setups are available"', async () => {
    const r = await book('c3', slot(2, D(), PM(3))).expect(409);
    expect(r.body.error.message).toBe('This time slot is already booked. No other setups are available for the selected time. Please choose another time.');
    expect(r.body.error.details[0].alternatives).toEqual([]);
  });

  it('11. admin booking blocks the customer and the customer booking blocks the admin', async () => {
    await book('c4', slot(3, D(), PM(3))).expect(409); // admin-made booking blocks the customer
    const r = await adminBook(slot(1, D(), PM(3)), '+919811100002').expect(409); // customer-made booking blocks the admin
    expect(r.body.error.message).toMatch(/already booked/);
    // Both sides read the same slots: the public schedule (customer page) and the admin list agree.
    const sched = await schedule(D());
    for (const s of sched.stations) expect(s.busy).toContain(PM(3));
    const list = await admin('get', `/bookings?from=${D()}&to=${D()}&stationId=${setup(1)}`).expect(200);
    expect(list.body.data.map((b: { stationId?: string; status: string }) => b.status)).toEqual(['HELD']);
  });

  it('5. Setup 1 on another date at the same time is allowed', async () => {
    await book('c4', slot(1, day(4), PM(3))).expect(201);
  });
});

describe('6/7. duration-based overlap', () => {
  const D = () => day(5);
  it('Setup 1 booked 3 PM - 5 PM: 3-4, 4-5 and 4:30-5:30 are rejected; 5-6 is allowed', async () => {
    await book('c5', slot(1, D(), PM(3), 120)).expect(201);
    await book('c6', slot(1, D(), PM(3))).expect(409);
    await book('c6', slot(1, D(), PM(4))).expect(409);
    await book('c6', slot(1, D(), PM(4, 30))).expect(409);
    await book('c6', slot(1, D(), PM(2), 120)).expect(409); // 2-4 overlaps the start
    await book('c6', slot(1, D(), PM(5))).expect(201); // starts exactly when the other ends
    await book('c6', slot(1, D(), PM(1), 120)).expect(201); // 1-3 ends exactly when the other starts
  });
});

describe('8. cancelled bookings release their slots', () => {
  it('customer cancels Setup 2 → another customer can take it; cancelled rows do not count as busy', async () => {
    const D = day(6);
    const first = (await book('c1', slot(2, D, PM(6))).expect(201)).body.data as { id: string };
    await book('c2', slot(2, D, PM(6))).expect(409);
    await me('c1', 'post', `/bookings/${first.id}/cancel`, { reason: 'Plans changed' }).expect(200);
    expect(await busyOf(D, 2)).toEqual([]);
    await book('c2', slot(2, D, PM(6))).expect(201);
  });

  it('admin cancels → the slot is free on the customer side', async () => {
    const D = day(6);
    const made = (await adminBook(slot(3, D, PM(7)), '+919811100003').expect(201)).body.data as { id: string };
    expect(await busyOf(D, 3)).toContain(PM(7));
    await admin('post', `/bookings/${made.id}/cancel`, { reason: 'Customer called', refundAmount: '0.00' }).expect(200);
    expect(await busyOf(D, 3)).not.toContain(PM(7));
    await book('c3', slot(3, D, PM(7))).expect(201);
  });
});

describe('10. simultaneous requests cannot create duplicates', () => {
  it('customers and the desk race for Setup 1 at 8 PM: exactly one booking', async () => {
    const D = day(7);
    const body = slot(1, D, PM(8));
    const results = await Promise.all([
      ...(['c1', 'c2', 'c3', 'c4'] as const).map((c) => book(c, body)),
      adminBook(body, '+919811100004'),
      adminBook(body, '+919811100005'),
    ]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await basePrisma().bookingSlot.count({ where: { stationId: setup(1), slotStart: { gte: new Date(`${D}T00:00:00Z`) }, booking: { startAt: { lt: new Date(`${day(8)}T00:00:00Z`) } } } })).toBe(4);
    // The other setups are untouched.
    expect(await busyOf(D, 2)).toEqual([]);
    expect(await busyOf(D, 3)).toEqual([]);
  });
});

describe('one customer, several separate slots on one setup', () => {
  const D = () => day(11);
  const win = (startMinute: number, durationMinutes = 60) => ({ startMinute, durationMinutes });

  let held: string[] = [];
  it('customer holds 2-4 PM and 6-7 PM on Setup 1 in one go: two bookings, both slots busy', async () => {
    const r = await me('c7', 'post', '/bookings/batch', { ...slot(1, D(), PM(2), 120), extraWindows: [win(PM(6))] }).expect(201);
    const list = r.body.data.bookings as Array<{ id: string; bookingNumber: string; startAt: string }>;
    expect(list).toHaveLength(2);
    expect(new Set(list.map((b) => b.bookingNumber)).size).toBe(2);
    held = list.map((b) => b.id);
    const busy = await busyOf(D(), 1);
    expect(busy).toContain(PM(2));
    expect(busy).toContain(PM(3, 45));
    expect(busy).toContain(PM(6));
    expect(busy).not.toContain(PM(4));
    expect(busy).not.toContain(PM(5));
  });

  it('all or nothing: if one of the times is taken, no hold is kept and the 409 names that time', async () => {
    const before = await busyOf(D(), 1);
    const r = await me('c8', 'post', '/bookings/batch', { ...slot(1, D(), PM(4)), extraWindows: [win(PM(6))] }).expect(409);
    expect(r.body.error.message).toMatch(/6:00 PM/);
    expect(r.body.error.message).toMatch(/already booked/);
    expect(await busyOf(D(), 1)).toEqual(before); // the 4 PM hold was released again
    // c8 holds nothing now: the rolled-back hold does not count against the open-hold limit.
    await me('c8', 'post', '/bookings/batch', { ...slot(3, D(), PM(4)), extraWindows: [win(PM(6)), win(PM(8))] }).expect(201);
  });

  it('cancelling one of the sessions frees only that time', async () => {
    await me('c7', 'post', `/bookings/${held[1]}/cancel`, { reason: 'Only need the first' }).expect(200);
    const busy = await busyOf(D(), 1);
    expect(busy).toContain(PM(2));
    expect(busy).not.toContain(PM(6));
    await me('c7', 'post', `/bookings/${held[0]}/cancel`, {}).expect(200);
  });

  it('overlapping times in one request are rejected', async () => {
    await me('c7', 'post', '/bookings/batch', { ...slot(2, D(), PM(2), 120), extraWindows: [win(PM(3))] }).expect(422);
  });

  it('desk books 9-10 AM and 11 AM-12 PM on Setup 2 with one cash payment split over both', async () => {
    const quote = await admin('post', '/bookings/office-quote', { stationIds: [setup(2)], date: D(), startMinute: 9 * 60, durationMinutes: 60, players: 1, extraWindows: [win(11 * 60)] }).expect(200);
    expect(quote.body.data.lines).toHaveLength(2);
    const r = await adminBook({ stationId: setup(2), date: D(), startMinute: 9 * 60, durationMinutes: 60, players: 1, extraWindows: [win(11 * 60)] }).expect(201);
    expect(r.body.data.bookings).toHaveLength(2);
    const busy = await busyOf(D(), 2);
    expect(busy).toContain(9 * 60);
    expect(busy).toContain(11 * 60);
    expect(busy).not.toContain(10 * 60);
  });

  it('desk: one taken time rejects the whole request and creates nothing', async () => {
    const before = await busyOf(D(), 2);
    await adminBook({ stationId: setup(2), date: D(), startMinute: 10 * 60, durationMinutes: 60, players: 1, extraWindows: [win(11 * 60)] }).expect(409);
    expect(await busyOf(D(), 2)).toEqual(before);
  });
});

describe('inactive setups', () => {
  it('a deactivated setup takes no new bookings and is not offered as an alternative', async () => {
    const D = day(8);
    await basePrisma().station.update({ where: { id: setup(3) }, data: { isActive: false } });
    try {
      await book('c5', slot(3, D, PM(3))).expect(404);
      await book('c5', slot(1, D, PM(3))).expect(201);
      const r = await book('c6', slot(1, D, PM(3))).expect(409);
      expect(r.body.error.message).toBe('This time slot is already booked. Please select another setup (Setup 2).');
    } finally {
      await basePrisma().station.update({ where: { id: setup(3) }, data: { isActive: true } });
    }
  });
});

describe('13. real-time sync between the customer website and the admin panel', () => {
  const connect = (auth: object) =>
    new Promise<Socket>((resolve, reject) => {
      const sock = ioClient(`http://127.0.0.1:${port}`, { path: REALTIME_PATH, transports: ['websocket'], auth, extraHeaders: { Host: A.host }, reconnection: false, forceNew: true });
      sock.on('connect', () => resolve(sock));
      sock.on('connect_error', (e) => reject(e));
    });
  const next = (sock: Socket, event: string, ms = 5000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no ${event}`)), ms);
      sock.once(event, (p: Record<string, unknown>) => {
        clearTimeout(t);
        resolve(p);
      });
    });

  it('customer books / admin books / either cancels → both sides are told, and the schedule shows it', async () => {
    const site = await connect({ kind: 'public' }); // customer booking page (no sign-in needed)
    const desk = await connect({ kind: 'staff', token: tok.manager }); // admin panel
    try {
      const D = day(9);
      // 1. Customer books Setup 1 at 3 PM → admin is told and sees it booked.
      let siteEv = next(site, 'availability');
      let deskEv = next(desk, 'booking');
      const c = (await book('c1', slot(1, D, PM(3))).expect(201)).body.data as { id: string };
      expect(await deskEv).toMatchObject({ bookingId: c.id });
      await siteEv;
      expect((await admin('get', `/bookings?from=${D}&to=${D}&stationId=${setup(1)}`).expect(200)).body.data).toHaveLength(1);

      // 2. Admin books Setup 2 at 4 PM → the customer page is told and shows it booked; a stale customer page is refused.
      siteEv = next(site, 'availability');
      const a = (await adminBook(slot(2, D, PM(4)), '+919811100006').expect(201)).body.data as { id: string };
      await siteEv;
      expect(await busyOf(D, 2)).toContain(PM(4));
      await book('c2', slot(2, D, PM(4))).expect(409);

      // 3. Setup 1 booking does not touch Setups 2 and 3 at 3 PM.
      expect(await busyOf(D, 2)).not.toContain(PM(3));
      expect(await busyOf(D, 3)).toEqual([]);

      // 4. Admin cancels Setup 2 → customer page told, slot free again.
      siteEv = next(site, 'availability');
      await admin('post', `/bookings/${a.id}/cancel`, { reason: 'Desk cancel', refundAmount: '0.00' }).expect(200);
      await siteEv;
      expect(await busyOf(D, 2)).toEqual([]);

      // 5. Customer cancels Setup 1 → admin told with the new status.
      deskEv = next(desk, 'booking');
      await me('c1', 'post', `/bookings/${c.id}/cancel`, { reason: 'Changed plans' }).expect(200);
      expect(await deskEv).toMatchObject({ bookingId: c.id, status: 'CANCELLED' });
      expect(await busyOf(D, 1)).toEqual([]);
    } finally {
      site.disconnect();
      desk.disconnect();
    }
  });
});

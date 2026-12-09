/**
 * New booking → customer step: verify name + mobile against real customer records (read-only), register a new
 * customer once (no duplicate mobiles, even under a race), and book against the chosen customer id.
 */
import { addDaysIso, localIsoDate } from '@gcs/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let B: TenantFixture;
let stopWorkers: () => Promise<void>;
const tok: Record<string, string> = {};
const db = () => basePrisma();
const post = (who: string, path: string, body: object, host = A.host) => request(app).post(`/api/v1/admin${path}`).set('Host', host).set('Authorization', `Bearer ${tok[who]}`).send(body);

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('custa');
  B = await createTenantFixture('custb');
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  await addStaff(A.tenantId, '+919700000401', 'RECEPTIONIST');
  await addStaff(B.tenantId, '+919700000402', 'MANAGER');
  await db().staff.updateMany({ data: { allBranches: true } });
  await db().user.create({ data: { tenantId: A.tenantId, phone: '+919811100001', name: 'Arun  Kumar', referralCode: 'REFA0001' } });
  await db().user.create({ data: { tenantId: A.tenantId, phone: '+919811100002', name: 'Blocked Guy', status: 'BLOCKED', referralCode: 'REFA0002' } });
  stopWorkers = startMessagingWorkers();
  tok.desk = (await otpLogin(app, A.host, '+919700000401', '/api/v1/admin/auth')).res.body.data.accessToken;
  tok.other = (await otpLogin(app, B.host, '+919700000402', '/api/v1/admin/auth')).res.body.data.accessToken;
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('customer verification', () => {
  it('finds an existing customer by mobile + name, ignoring case and extra spaces', async () => {
    const r = await post('desk', '/customers-verify', { name: '  arun kumar ', phone: '9811100001' }).expect(200);
    expect(r.body.data).toMatchObject({ result: 'FOUND', customer: { name: 'Arun  Kumar', phone: '+919811100001' } });
  });

  it('a mobile with a different name is never treated as a new customer', async () => {
    const r = await post('desk', '/customers-verify', { name: 'Someone Else', phone: '9811100001' }).expect(200);
    expect(r.body.data.result).toBe('NAME_MISMATCH');
    await post('desk', '/customers-register', { name: 'Someone Else', phone: '9811100001' }).expect(409);
    expect(await db().user.count({ where: { tenantId: A.tenantId, phone: '+919811100001' } })).toBe(1);
  });

  it('blocked customers are reported, not booked', async () => {
    expect((await post('desk', '/customers-verify', { name: 'Blocked Guy', phone: '9811100002' }).expect(200)).body.data.result).toBe('BLOCKED');
  });

  it('validates name and Indian 10-digit mobile', async () => {
    await post('desk', '/customers-verify', { name: ' ', phone: '9811100001' }).expect(422);
    await post('desk', '/customers-verify', { name: 'Arun', phone: '12345' }).expect(422);
    await post('desk', '/customers-verify', { name: 'Arun', phone: '5811100001' }).expect(422);
  });

  it('not found → nothing saved until NEW CUSTOMER; registering saves once (also under a race)', async () => {
    const r = await post('desk', '/customers-verify', { name: 'Priya  S', phone: '9822200001' }).expect(200);
    expect(r.body.data).toEqual({ result: 'NOT_FOUND', customer: null });
    expect(await db().user.count({ where: { tenantId: A.tenantId, phone: '+919822200001' } })).toBe(0);

    const [a, b] = await Promise.all([post('desk', '/customers-register', { name: ' Priya  S ', phone: '9822200001' }), post('desk', '/customers-register', { name: 'Priya S', phone: '9822200001' })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const created = (a.status === 201 ? a : b).body.data;
    expect(created).toMatchObject({ name: 'Priya S', phone: '+919822200001' });
    expect(await db().user.count({ where: { tenantId: A.tenantId, phone: '+919822200001' } })).toBe(1);
    expect((await post('desk', '/customers-verify', { name: 'priya s', phone: '9822200001' }).expect(200)).body.data.result).toBe('FOUND');

    // The booking keeps the chosen customer id.
    const date = addDaysIso(localIsoDate(new Date(), 'Asia/Kolkata'), 1);
    const bk = await post('desk', '/bookings', { customerId: created.id, customerPhone: '9822200001', customerName: 'Priya S', stationId: A.stationIds[0], date, startMinute: 600, durationMinutes: 60, players: 1 }).expect(201);
    expect((await db().booking.findUniqueOrThrow({ where: { id: bk.body.data.id } })).userId).toBe(created.id);
    // A customer id that does not own the mobile is refused.
    await post('desk', '/bookings', { customerId: created.id, customerPhone: '9811100001', stationId: A.stationIds[1], date, startMinute: 600, durationMinutes: 60, players: 1 }).expect(422);
  });

  it('another cafe cannot see this cafe’s customers', async () => {
    expect((await post('other', '/customers-verify', { name: 'Arun Kumar', phone: '9811100001' }, B.host).expect(200)).body.data.result).toBe('NOT_FOUND');
  });
});

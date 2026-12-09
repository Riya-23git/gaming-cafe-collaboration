/**
 * New booking → CASH: snacks added to the booking bill (priced from the menu, stock taken), cash received in full or
 * in part, the balance collected later in more parts, every collection kept as its own payment row.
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
let stopWorkers: () => Promise<void>;
let token = '';
let fries = '';
let soda = '';
let date = '';
const db = () => basePrisma();
let keyN = 0;
const post = (path: string, body: object, key?: string) => request(app).post(`/api/v1/admin${path}`).set('Host', A.host).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key ?? `k-${++keyN}-${Date.now()}`).send(body);
const get = (path: string) => request(app).get(`/api/v1/admin${path}`).set('Host', A.host).set('Authorization', `Bearer ${token}`);
const cash = (amount: string) => [{ method: 'CASH', amount }];
const pay = (bookingId: string, amount: string, key?: string) => post('/pos/bill/pay', { target: { bookingId }, payments: cash(amount) }, key);
const money = async (id: string) => {
  const b = await db().booking.findUniqueOrThrow({ where: { id } });
  return { total: b.total.toFixed(2), paid: b.amountPaid.toFixed(2) };
};

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('cashsnk');
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  await addStaff(A.tenantId, '+919700000501', 'MANAGER');
  await db().staff.updateMany({ data: { allBranches: true } });
  const cat = await db().menuCategory.create({ data: { tenantId: A.tenantId, name: 'Snacks', slug: 'snacks' } });
  fries = (await db().menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Fries', price: '80.00', trackInventory: true, stockQuantity: 5 } })).id;
  soda = (await db().menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Soda', price: '40.00' } })).id;
  await db().menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Sold out', price: '10.00', trackInventory: true, stockQuantity: 0 } });
  stopWorkers = startMessagingWorkers();
  token = (await otpLogin(app, A.host, '+919700000501', '/api/v1/admin/auth')).res.body.data.accessToken;
  date = addDaysIso(localIsoDate(new Date(), 'Asia/Kolkata'), 1);
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

const booking = (station: number, startMinute: number, extra: object) =>
  post('/bookings', { customerPhone: '9833300001', customerName: 'Cash Test', stationId: A.stationIds[station], date, startMinute, durationMinutes: 60, players: 1, ...extra });

describe('ADD SNACKS', () => {
  it('lists only available, in-stock snacks with picture and price', async () => {
    const r = await get('/booking-snacks').expect(200);
    expect(r.body.data.map((s: { name: string }) => s.name).sort()).toEqual(['Fries', 'Soda']);
    expect(r.body.data.find((s: { name: string }) => s.name === 'Fries')).toMatchObject({ price: '80.00', stock: 5, category: 'Snacks' });
  });

  it('the quote splits gaming and snacks amounts', async () => {
    const plain = await post('/bookings/office-quote', { stationIds: [A.stationIds[0]], date, startMinute: 600, durationMinutes: 60, players: 1 }).expect(200);
    const q = await post('/bookings/office-quote', { stationIds: [A.stationIds[0]], date, startMinute: 600, durationMinutes: 60, players: 1, food: [{ menuItemId: fries, quantity: 2 }, { menuItemId: soda, quantity: 1 }] }).expect(200);
    expect(q.body.data.snacksAmount).toBe('200.00');
    expect(q.body.data.gamingAmount).toBe(plain.body.data.total);
    expect(Number(q.body.data.total)).toBeCloseTo(Number(plain.body.data.total) + 200, 2);
    expect(q.body.data.food).toHaveLength(2);
  });

  it('refuses more snacks than are in stock', async () => {
    const r = await post('/bookings/office-quote', { stationIds: [A.stationIds[0]], date, startMinute: 600, durationMinutes: 60, players: 1, food: [{ menuItemId: fries, quantity: 6 }] });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
});

describe('CASH payment', () => {
  it('full cash with snacks → PAID, snacks order linked, stock taken', async () => {
    const q = await post('/bookings/office-quote', { stationIds: [A.stationIds[0]], date, startMinute: 600, durationMinutes: 60, players: 1, food: [{ menuItemId: fries, quantity: 2 }] }).expect(200);
    const r = await booking(0, 600, { food: [{ menuItemId: fries, quantity: 2 }], payments: cash(q.body.data.total) }).expect(201);
    expect(r.body.data.paymentError).toBeNull();
    expect(r.body.data.collected).toBe(q.body.data.total);
    const id = r.body.data.bookings[0].id;
    expect(await money(id)).toEqual({ total: q.body.data.total, paid: q.body.data.total });
    expect((await get(`/pos/bill?bookingId=${id}`).expect(200)).body.data.balance).toBe('0.00');
    expect(await db().order.count({ where: { bookingId: id } })).toBe(1);
    expect((await db().menuItem.findUniqueOrThrow({ where: { id: fries } })).stockQuantity).toBe(3);
  });

  it('partial cash → PARTIALLY PAID; the balance is collected later in parts with a full history', async () => {
    const r = await booking(1, 600, { food: [{ menuItemId: soda, quantity: 1 }], payments: cash('100.00') }).expect(201);
    const id = r.body.data.bookings[0].id;
    const total = Number(r.body.data.total);
    expect(r.body.data.collected).toBe('100.00');
    let m = await money(id);
    expect(m.paid).toBe('100.00');
    const balance = (total - 100).toFixed(2);
    expect((await get(`/pos/bill?bookingId=${id}`).expect(200)).body.data.balance).toBe(balance);

    // Over the outstanding balance, zero and negative are refused; nothing is recorded.
    expect((await pay(id, (total - 100 + 1).toFixed(2))).status).toBe(422);
    expect((await pay(id, '0')).status).toBe(422);
    expect((await pay(id, '-10')).status).toBe(422);

    // Second part, sent twice with one key: recorded once.
    const key = `part2-${Date.now()}`;
    await pay(id, '50.00', key).expect(200);
    await pay(id, '50.00', key);
    m = await money(id);
    expect(m.paid).toBe('150.00');

    // Last part settles it.
    await pay(id, (total - 150).toFixed(2)).expect(200);
    m = await money(id);
    expect(m.paid).toBe(total.toFixed(2));
    expect((await get(`/pos/bill?bookingId=${id}`).expect(200)).body.data.balance).toBe('0.00');
    const rows = await db().payment.findMany({ where: { bookingId: id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((p) => p.amount.toFixed(2))).toEqual(['100.00', '50.00', (total - 150).toFixed(2)]);

    // Paid in full: nothing more can be taken.
    expect([409, 422]).toContain((await pay(id, '1.00')).status);
  });

  it('cash above the total is refused at booking time', async () => {
    const r = await booking(2, 600, { payments: cash('99999.00') });
    expect(r.status === 422 || Boolean(r.body.data?.paymentError)).toBe(true);
    if (r.status === 201) expect((await money(r.body.data.bookings[0].id)).paid).toBe('0.00');
  });
});

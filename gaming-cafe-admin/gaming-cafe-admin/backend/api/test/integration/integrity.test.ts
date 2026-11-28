/**
 * Phase 8 payment audit: the integrity checker must catch each kind of drift between a stored total and the rows it
 * summarises. A consistent cafe is built through the real APIs, verified clean, then corrupted one total at a time.
 */
import { addDaysIso, localIsoDate } from '@gcs/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { checkTenantIntegrity, INTEGRITY_KEY, runIntegrityAudit } from '../../src/modules/audit/integrity.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { runAsTenant } from '../../src/tenancy/context.js';
import { loadTenantSnapshot } from '../../src/tenancy/resolver.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let owner: string;
let customer: string;
let customerId: string;
let bookingId: string;
let stopWorkers: () => Promise<void>;
const db = () => basePrisma();
const check = async () => runAsTenant((await loadTenantSnapshot(A.tenantId))!, () => checkTenantIntegrity());
const errorsOf = async () => (await check()).filter((f) => f.severity === 'error').map((f) => f.check);
const admin = (method: 'get' | 'post', path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](`/api/v1/admin${path}`).set('Host', A.host).set('Authorization', `Bearer ${owner}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
let k = 0;
const key = () => `integrity-${Date.now()}-${k++}`;

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('integ');
  await addStaff(A.tenantId, '+919700000601', 'OWNER');
  stopWorkers = startMessagingWorkers();
  owner = (await otpLogin(app, A.host, '+919700000601', '/api/v1/admin/auth')).res.body.data.accessToken;
  const c = (await otpLogin(app, A.host, '+919811166601', '/api/v1/auth')).res.body.data;
  customer = c.accessToken;
  customerId = c.profile.id;
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  // Real flows: wallet credit, a booking paid from the wallet, part of it refunded, points adjusted, a drawer.
  await admin('post', `/customers/${customerId}/wallet`, { direction: 'CREDIT', amount: '1000.00', reason: 'test credit' }, { 'Idempotency-Key': key() }).expect(200);
  const day = addDaysIso(localIsoDate(new Date(), 'Asia/Kolkata'), 3);
  const b = await request(app).post('/api/v1/me/bookings').set('Host', A.host).set('Authorization', `Bearer ${customer}`).send({ stationId: A.stationIds[0], date: day, startMinute: 600, durationMinutes: 60, players: 1 }).expect(201);
  bookingId = b.body.data.id;
  await request(app).post(`/api/v1/me/bookings/${bookingId}/pay`).set('Host', A.host).set('Authorization', `Bearer ${customer}`).set('Idempotency-Key', key()).send({ method: 'WALLET', payFull: true }).expect(200);
  const pay = await db().payment.findFirstOrThrow({ where: { bookingId } });
  await admin('post', '/refunds', { paymentId: pay.id, amount: '50.00', reason: 'partial goodwill', refundTo: 'WALLET' }, { 'Idempotency-Key': key() }).expect((r) => expect([200, 201]).toContain(r.status));
  await admin('post', `/customers/${customerId}/points`, { points: 25, reason: 'welcome' }).expect((r) => expect([200, 201]).toContain(r.status));
  await admin('post', '/shifts', { branchId: A.branchId, openingCash: '500.00' }).expect(201);
  await admin('post', '/shifts/me/close', { countedCash: '480.00' }).expect(200);
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('payment & ledger integrity audit', () => {
  it('a cafe run through real flows is consistent', async () => {
    expect(await errorsOf()).toEqual([]);
    const pay = await db().payment.findFirstOrThrow({ where: { bookingId } });
    expect(pay.status).toBe('PARTIALLY_REFUNDED');
  });

  it('catches a booking whose paid or refunded total drifted', async () => {
    const b = await db().booking.findUniqueOrThrow({ where: { id: bookingId } });
    await db().booking.update({ where: { id: bookingId }, data: { amountPaid: b.amountPaid.plus(1), amountRefunded: b.amountRefunded.minus(1) } });
    expect(await errorsOf()).toEqual(expect.arrayContaining(['booking.paid_total', 'booking.refunded_total']));
    await db().booking.update({ where: { id: bookingId }, data: { amountPaid: b.amountPaid, amountRefunded: b.amountRefunded } });
  });

  it('catches a payment whose refunded amount or status disagrees with its refunds', async () => {
    const p = await db().payment.findFirstOrThrow({ where: { bookingId } });
    await db().payment.update({ where: { id: p.id }, data: { amountRefunded: '0.00' } });
    expect(await errorsOf()).toEqual(expect.arrayContaining(['payment.refunded_total', 'payment.status']));
    await db().payment.update({ where: { id: p.id }, data: { amountRefunded: p.amountRefunded } });
  });

  it('catches a wallet or points balance that does not match its ledger', async () => {
    const u = await db().user.findUniqueOrThrow({ where: { id: customerId } });
    await db().user.update({ where: { id: customerId }, data: { walletBalance: u.walletBalance.plus(10), loyaltyPoints: u.loyaltyPoints + 5 } });
    expect(await errorsOf()).toEqual(expect.arrayContaining(['wallet.balance', 'wallet.last_balance', 'loyalty.balance', 'loyalty.last_balance']));
    await db().user.update({ where: { id: customerId }, data: { walletBalance: u.walletBalance, loyaltyPoints: u.loyaltyPoints } });
  });

  it('catches a cash drawer whose expected cash or variance was altered', async () => {
    const s = await db().staffShift.findFirstOrThrow({ where: { tenantId: A.tenantId, status: 'CLOSED' } });
    expect(s.variance?.toFixed(2)).toBe('-20.00');
    await db().staffShift.update({ where: { id: s.id }, data: { expectedClosingCash: '480.00', variance: '0.00' } });
    expect(await errorsOf()).toContain('shift.expected_cash');
    await db().staffShift.update({ where: { id: s.id }, data: { expectedClosingCash: s.expectedClosingCash, variance: s.variance } });
  });

  it('catches gaps in invoice numbering and tournament slot drift', async () => {
    await db().numberSequence.create({ data: { tenantId: A.tenantId, key: 'invoice-2627', prefix: 'INV2627', current: 2 } });
    const base = { tenantId: A.tenantId, branchId: A.branchId, placeOfSupply: 'TN', subtotal: '100.00', cgst: '0.00', sgst: '0.00', igst: '0.00', total: '100.00', lines: [], status: 'ISSUED' as const, accessToken: 'tok-integrity-1', issuedAt: new Date() };
    await db().taxInvoice.create({ data: { ...base, invoiceNumber: 'INV2627-000002' } });
    await db().tournament.create({ data: { tenantId: A.tenantId, title: 'Drift Cup', slug: 'drift-cup', prizeInfo: {}, maxSlots: 4, registeredCount: 3, registrationClosesAt: new Date(Date.now() + 86_400_000), startsAt: new Date(Date.now() + 2 * 86_400_000), status: 'PUBLISHED' } });
    expect(await errorsOf()).toEqual(expect.arrayContaining(['invoice.gap', 'tournament.slots']));
    await db().taxInvoice.deleteMany({ where: { tenantId: A.tenantId } });
    await db().numberSequence.deleteMany({ where: { tenantId: A.tenantId, key: 'invoice-2627' } });
    await db().tournament.deleteMany({ where: { tenantId: A.tenantId, slug: 'drift-cup' } });
  });

  it('a check-only run (restore drills) reports findings without storing them or writing the platform log', async () => {
    await redis().set(INTEGRITY_KEY(), JSON.stringify({ at: 'sentinel', errors: 0 }));
    const u = await db().user.findUniqueOrThrow({ where: { id: customerId } });
    await db().user.update({ where: { id: customerId }, data: { walletBalance: u.walletBalance.plus(1) } });
    const logged = await db().platformAuditLog.count({ where: { action: 'integrity.errors_found' } });
    const r = await runIntegrityAudit(new Date(), { record: false });
    expect(r.errors).toBeGreaterThan(0);
    expect(JSON.parse((await redis().get(INTEGRITY_KEY()))!).at).toBe('sentinel');
    expect(await db().platformAuditLog.count({ where: { action: 'integrity.errors_found' } })).toBe(logged);
    await db().user.update({ where: { id: customerId }, data: { walletBalance: u.walletBalance } });
  });

  it('the daily run stores a summary for System status and is clean again', async () => {
    const r = await runIntegrityAudit();
    expect(r).toMatchObject({ tenants: 1, errors: 0 });
    const stored = JSON.parse((await redis().get(INTEGRITY_KEY()))!) as { at: string; errors: number };
    expect(stored.errors).toBe(0);
  });
});

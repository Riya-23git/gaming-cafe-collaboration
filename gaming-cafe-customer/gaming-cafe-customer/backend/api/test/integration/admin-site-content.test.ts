/**
 * Phase 4 Cafe Admin website content: memberships (plan flag + decimals), event packages (archive),
 * enquiry workflow (RBAC), review moderation (cannot edit customer text) and tenant isolation.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { invalidateTenantCache } from '../../src/tenancy/resolver.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let B: TenantFixture;
let stop: () => Promise<void>;
let manager: string;
let staff: string;
let managerB: string;
const call = (token: string, host: string, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) =>
  request(app)[method](`/api/v1/admin${path}`).set('Host', host).set('Authorization', `Bearer ${token}`).send(body);

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha');
  B = await createTenantFixture('bravo');
  await addStaff(A.tenantId, '+919600000001', 'MANAGER');
  await addStaff(A.tenantId, '+919600000002', 'STAFF');
  await addStaff(B.tenantId, '+919600000003', 'MANAGER');
  stop = startMessagingWorkers();
  manager = (await otpLogin(app, A.host, '+919600000001', '/api/v1/admin/auth')).res.body.data.accessToken;
  staff = (await otpLogin(app, A.host, '+919600000002', '/api/v1/admin/auth')).res.body.data.accessToken;
  managerB = (await otpLogin(app, B.host, '+919600000003', '/api/v1/admin/auth')).res.body.data.accessToken;
});

afterAll(async () => {
  await stop();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('memberships', () => {
  const plan = { name: 'Gold monthly', price: '1499', durationDays: 30, discountPercent: 10, includedHours: 8, benefits: ['Priority booking'] };
  it('need the plan feature, then store money as exact decimals and show publicly', async () => {
    expect((await call(manager, A.host, 'post', '/membership-plans', plan).expect(403)).body.error.code).toBe('FEATURE_NOT_AVAILABLE');
    await basePrisma().plan.updateMany({ data: { features: { memberships: true } } });
    await invalidateTenantCache(A.tenantId);
    const res = await call(manager, A.host, 'post', '/membership-plans', plan).expect(201);
    expect(res.body.data).toMatchObject({ price: '1499.00', discountPercent: '10.00', includedHours: '8.00' });
    await call(manager, A.host, 'post', '/membership-plans', { ...plan, discountPercent: 120 }).expect(422);
    const pub = await request(app).get('/api/v1/public/memberships').set('Host', A.host).expect(200);
    expect(pub.body.data.map((p: { name: string }) => p.name)).toEqual(['Gold monthly']);
    await request(app).get('/api/v1/public/memberships').set('Host', B.host).expect(200).then((r) => expect(r.body.data).toEqual([]));
  });
  it('staff without pricing permission cannot create plans', async () => {
    await call(staff, A.host, 'post', '/membership-plans', plan).expect(403);
  });
});

describe('event packages & enquiries', () => {
  let pkgId: string;
  it('packages validate guest ranges, show publicly, and are archived when enquiries reference them', async () => {
    const pkg = { type: 'BIRTHDAY', title: 'Birthday bash', slug: 'birthday-bash', priceFrom: '2999', inclusions: ['2 hours of play', 'Cake table'], minGuests: 5, maxGuests: 20 };
    await call(manager, A.host, 'post', '/event-packages', { ...pkg, minGuests: 30 }).expect(422);
    pkgId = (await call(manager, A.host, 'post', '/event-packages', pkg).expect(201)).body.data.id;
    const pub = await request(app).get('/api/v1/public/events').set('Host', A.host).expect(200);
    expect(pub.body.data[0]).toMatchObject({ title: 'Birthday bash', priceFrom: '2999.00', inclusions: ['2 hours of play', 'Cake table'] });
    // An enquiry naming another tenant's package is rejected exactly like an unknown id (no existence leak).
    await request(app).post('/api/v1/public/enquiries').set('Host', B.host).send({ name: 'Mallory', phone: '9840012399', eventPackageId: pkgId }).expect(422);
    await request(app).post('/api/v1/public/enquiries').set('Host', A.host).send({ name: 'Kavya R', phone: '9840012388', eventPackageId: pkgId, guests: 12 }).expect(201);
    const del = await call(manager, A.host, 'delete', `/event-packages/${pkgId}`).expect(200);
    expect(del.body.data).toMatchObject({ archived: true });
    expect((await request(app).get('/api/v1/public/events').set('Host', A.host).expect(200)).body.data).toEqual([]);
  });

  it('enquiry status: managers update, staff can view only, other tenants see nothing', async () => {
    const list = await call(staff, A.host, 'get', '/enquiries').expect(200);
    const enq = list.body.data[0];
    expect(enq).toMatchObject({ name: 'Kavya R', status: 'NEW', eventPackage: { title: 'Birthday bash' } });
    await call(staff, A.host, 'put', `/enquiries/${enq.id}/status`, { status: 'CONTACTED' }).expect(403);
    await call(manager, A.host, 'put', `/enquiries/${enq.id}/status`, { status: 'CONTACTED' }).expect(200);
    await call(manager, A.host, 'put', `/enquiries/${enq.id}/status`, { status: 'LOST' }).expect(422);
    expect((await call(manager, A.host, 'get', '/enquiries?status=CONTACTED').expect(200)).body.data).toHaveLength(1);
    await call(managerB, B.host, 'put', `/enquiries/${enq.id}/status`, { status: 'CLOSED' }).expect(404);
    expect((await call(managerB, B.host, 'get', '/enquiries').expect(200)).body.data).toEqual([]);
  });
});

describe('review moderation', () => {
  it('can publish or hide a review, never rewrite it; foreign tenants cannot touch it', async () => {
    const db = basePrisma();
    const booking = await db.booking.create({
      data: { tenantId: A.tenantId, bookingNumber: 'BK-MOD', branchId: A.branchId, stationId: A.stationIds[0]!, userId: A.userId, startAt: new Date('2026-10-01T10:00:00Z'), endAt: new Date('2026-10-01T11:00:00Z'), durationMinutes: 60, subtotal: '150.00', total: '150.00', advanceRequired: '0.00', pricingSnapshot: {}, qrToken: 'qr-mod', status: 'COMPLETED' },
    });
    const review = await db.review.create({ data: { tenantId: A.tenantId, bookingId: booking.id, userId: A.userId, rating: 4, comment: 'Good controllers', status: 'PENDING' } });
    await call(managerB, B.host, 'put', `/reviews/${review.id}`, { status: 'PUBLISHED' }).expect(404);
    await call(staff, A.host, 'put', `/reviews/${review.id}`, { status: 'PUBLISHED' }).expect(403);
    await call(manager, A.host, 'put', `/reviews/${review.id}`, { status: 'PUBLISHED', comment: 'Best cafe ever!!!', rating: 5 }).expect(200);
    const row = await db.review.findUniqueOrThrow({ where: { id: review.id } });
    expect(row).toMatchObject({ status: 'PUBLISHED', rating: 4, comment: 'Good controllers' });
    expect(row.publishedAt).toBeTruthy();
    await call(manager, A.host, 'put', `/reviews/${review.id}`, { status: 'REJECTED' }).expect(200);
    expect((await request(app).get('/api/v1/public/reviews').set('Host', A.host).expect(200)).body.data.count).toBe(0);
    const audit = await db.auditLog.findMany({ where: { tenantId: A.tenantId, entityId: review.id }, select: { action: true } });
    expect(audit.map((a) => a.action).sort()).toEqual(['review.published', 'review.rejected']);
  });
});

describe('gallery isolation', () => {
  it("one cafe can't edit or delete another cafe's photo", async () => {
    const g = await call(manager, A.host, 'post', '/gallery', { category: 'INTERIOR', altText: 'Front desk at night', imageUrl: '/api/files/tenants/x/gallery/a-960.webp' }).expect(201);
    await call(managerB, B.host, 'put', `/gallery/${g.body.data.id}`, { category: 'INTERIOR', altText: 'hijacked photo', imageUrl: 'https://evil.example.com/x.webp' }).expect(404);
    await call(managerB, B.host, 'delete', `/gallery/${g.body.data.id}`).expect(404);
    await call(manager, A.host, 'post', '/gallery', { category: 'INTERIOR', altText: 'Traversal', imageUrl: '/api/files/tenants/../../etc/passwd' }).expect(422);
  });
});

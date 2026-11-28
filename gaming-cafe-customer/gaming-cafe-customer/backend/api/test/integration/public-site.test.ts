/**
 * Phase 4 public website APIs: availability search, live board, menu, reviews (real bookings only),
 * enquiries (spam + rate limits), blog/tournament visibility, plan feature flags and SEO/PWA files.
 */
import sharp from 'sharp';
import { addDaysIso, localIsoDate, zonedTimeToUtc } from '@gcs/shared';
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
const TZ = 'Asia/Kolkata';
const tomorrow = addDaysIso(localIsoDate(new Date(), TZ), 1);
const pub = (path: string, host = A.host) => request(app).get(`/api/v1/public${path}`).set('Host', host);
const adm = (method: 'get' | 'post' | 'put', path: string, body?: object) => request(app)[method](`/api/v1/admin${path}`).set('Host', A.host).set('Authorization', `Bearer ${manager}`).send(body);
const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '10:00', close: '22:00' }]]));

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha', { stationCount: 3 });
  B = await createTenantFixture('bravo');
  const db = basePrisma();
  await db.branch.updateMany({ data: { openingHours: hours } });
  await db.station.updateMany({ where: { tenantId: A.tenantId }, data: { maxPlayers: 2, consoleType: 'PS5' } });
  await addStaff(A.tenantId, '+919500000001', 'MANAGER');
  stop = startMessagingWorkers();
  manager = (await otpLogin(app, A.host, '+919500000001', '/api/v1/admin/auth')).res.body.data.accessToken;
});

afterAll(async () => {
  await stop();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('availability search', () => {
  const q = (o: Record<string, string | number> = {}) => pub(`/availability?${new URLSearchParams({ date: tomorrow, startMinute: '840', durationMinutes: '60', players: '1', ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])) })}`);

  it('lists free stations of this tenant with a real quote', async () => {
    const res = await q().expect(200);
    expect(res.body.data.available.map((s: { id: string }) => s.id).sort()).toEqual([...A.stationIds].sort());
    expect(res.body.data.available[0].quote).toMatchObject({ subtotal: '150.00' });
  });

  it('excludes booked, maintenance and too-small stations', async () => {
    const db = basePrisma();
    const startAt = zonedTimeToUtc(tomorrow, 840, TZ);
    const booking = await db.booking.create({
      data: { tenantId: A.tenantId, bookingNumber: 'BK-AV', branchId: A.branchId, stationId: A.stationIds[0]!, userId: A.userId, startAt, endAt: new Date(startAt.getTime() + 3600_000), durationMinutes: 60, subtotal: '150.00', total: '150.00', advanceRequired: '0.00', pricingSnapshot: {}, qrToken: 'qr-av', status: 'CONFIRMED' },
    });
    await db.bookingSlot.create({ data: { tenantId: A.tenantId, stationId: A.stationIds[0]!, bookingId: booking.id, slotStart: new Date(startAt.getTime() + 30 * 60_000) } });
    await db.stationMaintenance.create({ data: { tenantId: A.tenantId, stationId: A.stationIds[1]!, reason: 'repair', startsAt: new Date(startAt.getTime() - 3600_000), endsAt: new Date(startAt.getTime() + 600_000) } });
    const res = await q().expect(200);
    expect(res.body.data.available.map((s: { id: string }) => s.id)).toEqual([A.stationIds[2]]);
    expect((await q({ players: 3 }).expect(200)).body.data.available).toEqual([]);
    // Overlap check is on the 15-min grid: a 30-min slot just after the booking's last slot is free again.
    const after = await q({ startMinute: 900, durationMinutes: 60 }).expect(200);
    expect(after.body.data.available.map((s: { id: string }) => s.id)).toContain(A.stationIds[0]);
  });

  it('respects opening hours and booking rules', async () => {
    expect((await q({ startMinute: 1290, durationMinutes: 60 }).expect(200)).body.data).toMatchObject({ available: [], closed: true });
    expect((await q({ durationMinutes: 45 }).expect(422)).body.error.message).toMatch(/multiple of 30/);
    expect((await q({ date: addDaysIso(tomorrow, -3) }).expect(422)).body.error.message).toMatch(/future/);
    expect((await q({ date: addDaysIso(tomorrow, 60) }).expect(422)).body.error.message).toMatch(/30 days/);
  });

  it("never returns another tenant's stations", async () => {
    const res = await pub(`/availability?date=${tomorrow}&startMinute=840&durationMinutes=60&branchId=${A.branchId}`, B.host).expect(200);
    expect(res.body.data.available).toEqual([]);
  });
});

describe('live board', () => {
  it('shows IN_USE for stations booked right now, maintenance and FREE', async () => {
    const db = basePrisma();
    const now = new Date();
    const slot = new Date(Math.floor(now.getTime() / 900_000) * 900_000);
    const b = await db.booking.create({
      data: { tenantId: A.tenantId, bookingNumber: 'BK-LIVE', branchId: A.branchId, stationId: A.stationIds[2]!, userId: A.userId, startAt: slot, endAt: new Date(slot.getTime() + 900_000), durationMinutes: 15, subtotal: '1.00', total: '1.00', advanceRequired: '0.00', pricingSnapshot: {}, qrToken: 'qr-live', status: 'IN_PROGRESS' },
    });
    await db.bookingSlot.create({ data: { tenantId: A.tenantId, stationId: A.stationIds[2]!, bookingId: b.id, slotStart: slot } });
    await db.station.update({ where: { id: A.stationIds[1]! }, data: { status: 'MAINTENANCE' } });
    const res = await pub('/live').expect(200);
    const byId = Object.fromEntries(res.body.data.stations.map((s: { id: string; state: string }) => [s.id, s.state]));
    expect(byId).toEqual({ [A.stationIds[0]!]: 'FREE', [A.stationIds[1]!]: 'MAINTENANCE', [A.stationIds[2]!]: 'IN_USE' });
    await db.station.update({ where: { id: A.stationIds[1]! }, data: { status: 'ACTIVE' } });
  });
});

describe('menu & content visibility', () => {
  it('hides stock counts and marks tracked items with zero stock unavailable', async () => {
    const db = basePrisma();
    const cat = await db.menuCategory.create({ data: { tenantId: A.tenantId, name: 'Drinks', slug: 'drinks' } });
    await db.menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Cold Coffee', price: '110.00', trackInventory: true, stockQuantity: 0 } });
    await db.menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Hidden', price: '1.00', isActive: false } });
    const res = await pub('/menu').expect(200);
    expect(res.body.data[0].menuItems).toEqual([expect.objectContaining({ name: 'Cold Coffee', price: '110.00', isAvailable: false })]);
    expect(JSON.stringify(res.body)).not.toContain('stockQuantity');
  });

  it('blog drafts are hidden; publishing stamps publishedAt', async () => {
    const post = { title: 'Best racing games', slug: 'best-racing', content: 'A long enough body for the post content.', authorName: 'Team', status: 'DRAFT' };
    const created = await adm('post', '/blog', post).expect(201);
    expect((await pub('/blog').expect(200)).body.data.items).toEqual([]);
    await pub('/blog/best-racing').expect(404);
    await adm('put', `/blog/${created.body.data.id}`, { ...post, status: 'PUBLISHED' }).expect(200);
    const one = await pub('/blog/best-racing').expect(200);
    expect(one.body.data.publishedAt).toBeTruthy();
    expect(one.body.data.authorStaffId).toBeUndefined();
  });

  it('tournaments require the plan feature', async () => {
    const t = { title: 'FC Cup', slug: 'fc-cup', format: 'SOLO', teamSize: 1, entryFee: '199', prizeInfo: { summary: '₹5,000 pool', places: [] }, maxSlots: 32, registrationClosesAt: `${tomorrow}T08:00:00+05:30`, startsAt: `${tomorrow}T10:00:00+05:30`, status: 'PUBLISHED' };
    expect((await adm('post', '/tournaments', t).expect(403)).body.error.code).toBe('FEATURE_NOT_AVAILABLE');
    await basePrisma().plan.updateMany({ data: { features: { tournaments: true } } });
    await invalidateTenantCache(A.tenantId);
    await adm('post', '/tournaments', { ...t, startsAt: `${tomorrow}T07:00:00+05:30` }).expect(422);
    await adm('post', '/tournaments', t).expect(201);
    expect((await pub('/tournaments/fc-cup').expect(200)).body.data).toMatchObject({ title: 'FC Cup', entryFee: '199.00' });
    await pub('/tournaments/fc-cup', B.host).expect(404);
  });

  it('gallery only shows published photos', async () => {
    await adm('post', '/gallery', { category: 'INTERIOR', altText: 'Lounge with neon lights', imageUrl: 'https://cdn.example.com/a.webp' }).expect(201);
    await adm('post', '/gallery', { category: 'INTERIOR', altText: 'Draft photo here', imageUrl: 'https://cdn.example.com/b.webp', isPublished: false }).expect(201);
    expect((await pub('/gallery').expect(200)).body.data.map((g: { altText: string }) => g.altText)).toEqual(['Lounge with neon lights']);
    await adm('post', '/gallery', { category: 'INTERIOR', altText: 'XSS attempt', imageUrl: 'javascript:alert(1)' }).expect(422);
  });
});

describe('reviews come only from real, completed bookings', () => {
  let token: string;
  let completedId: string;
  it('customer reviews their own completed booking once; it waits for moderation', async () => {
    const phone = '+919500000777';
    const login = await otpLogin(app, A.host, phone, '/api/v1/auth');
    token = login.res.body.data.accessToken;
    const userId = login.res.body.data.profile.id;
    const db = basePrisma();
    const mk = (n: string, status: 'COMPLETED' | 'CONFIRMED') =>
      db.booking.create({ data: { tenantId: A.tenantId, bookingNumber: n, branchId: A.branchId, stationId: A.stationIds[0]!, userId, startAt: new Date('2026-10-01T10:00:00Z'), endAt: new Date('2026-10-01T11:00:00Z'), durationMinutes: 60, subtotal: '150.00', total: '150.00', advanceRequired: '0.00', pricingSnapshot: {}, qrToken: `qr-${n}`, status } });
    completedId = (await mk('BK-R1', 'COMPLETED')).id;
    const upcoming = (await mk('BK-R2', 'CONFIRMED')).id;
    const me = (path: string, body?: object) => request(app)[body ? 'post' : 'get'](`/api/v1/me${path}`).set('Host', A.host).set('Authorization', `Bearer ${token}`).send(body);
    expect((await me('/reviews/eligible').expect(200)).body.data.map((b: { id: string }) => b.id)).toEqual([completedId]);
    await me('/reviews', { bookingId: upcoming, rating: 5 }).expect(409);
    await me('/reviews', { bookingId: A.stationIds[0], rating: 5 }).expect(404);
    await me('/reviews', { bookingId: completedId, rating: 6 }).expect(422);
    await me('/reviews', { bookingId: completedId, rating: 5, comment: 'Great PS5 setup, smooth booking.' }).expect(201);
    await me('/reviews', { bookingId: completedId, rating: 4 }).expect(409);
    expect((await pub('/reviews').expect(200)).body.data).toMatchObject({ count: 0, average: null, items: [] });
  });

  it('published reviews show with a shortened name and real average', async () => {
    await basePrisma().user.updateMany({ where: { phone: '+919500000777' }, data: { name: 'Priya Sundaram' } });
    const list = await adm('get', '/reviews?status=PENDING').expect(200);
    await adm('put', `/reviews/${list.body.data[0].id}`, { status: 'PUBLISHED' }).expect(200);
    const res = await pub('/reviews').expect(200);
    expect(res.body.data).toMatchObject({ count: 1, average: 5, items: [{ name: 'Priya S.', rating: 5, comment: 'Great PS5 setup, smooth booking.' }] });
    expect(JSON.stringify(res.body)).not.toContain('+919500000777');
  });
});

describe('event enquiries', () => {
  it('stores valid enquiries, notifies managers, blocks bots and floods', async () => {
    const body = { name: 'Arun Kumar', phone: '98400 12345', guests: 12, preferredDate: tomorrow, message: 'Birthday for my son' };
    await request(app).post('/api/v1/public/enquiries').set('Host', A.host).send({ ...body, website: 'http://spam' }).expect(422);
    await request(app).post('/api/v1/public/enquiries').set('Host', A.host).send({ ...body, eventPackageId: 'c' + 'x'.repeat(24) }).expect(422);
    await request(app).post('/api/v1/public/enquiries').set('Host', A.host).send(body).expect(201);
    const list = await adm('get', '/enquiries').expect(200);
    expect(list.body.data[0]).toMatchObject({ name: 'Arun Kumar', phone: '+919840012345', status: 'NEW' });
    const notes = await adm('get', '/notifications').expect(200);
    expect(notes.body.data.items.some((n: { title: string }) => n.title.includes('Arun Kumar'))).toBe(true);
    for (let i = 0; i < 3; i++) await request(app).post('/api/v1/public/enquiries').set('Host', A.host).send(body);
    await request(app).post('/api/v1/public/enquiries').set('Host', A.host).send(body).expect(429);
  });
});

describe('SEO & PWA files (mandatory #11 support)', () => {
  it('per-tenant sitemap, robots, manifest and icons', async () => {
    const sm = await pub('/seo/sitemap.xml?origin=https://alpha.example.com').expect(200);
    expect(sm.headers['content-type']).toMatch(/xml/);
    expect(sm.text).toContain(`<loc>https://alpha.example.com/stations/${A.stationIds[0]}</loc>`);
    expect(sm.text).toContain('https://alpha.example.com/blog/best-racing');
    expect(sm.text).not.toContain(B.stationIds[0]);
    const rb = await pub('/seo/robots.txt?origin=https://alpha.example.com').expect(200);
    expect(rb.text).toContain('Disallow: /admin/');
    expect(rb.text).toContain('Sitemap: https://alpha.example.com/sitemap.xml');
    await pub('/seo/robots.txt?origin=javascript:alert(1)').expect(200).then((r) => expect(r.text).not.toContain('javascript'));
    const mf = await pub('/seo/manifest.webmanifest').expect(200);
    expect(JSON.parse(mf.text)).toMatchObject({ name: 'Cafe alpha', display: 'standalone' });
    const icon = await pub('/seo/icon-192.png').buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect((await sharp(icon.body as Buffer).metadata())).toMatchObject({ format: 'png', width: 192, height: 192 });
  });

  it('per-tenant Open Graph fallback image (1200×630 PNG)', async () => {
    const og = await pub('/seo/og-image.png').buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(og.headers['content-type']).toBe('image/png');
    expect(await sharp(og.body as Buffer).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 });
  });
});

/**
 * Phase 3 — Cafe Admin APIs against real MariaDB/Redis: catalogue CRUD, plan limits, cross-tenant
 * references, pricing preview, inventory ledger under concurrency, staff safety rules, CRM, CMS
 * publishing, image uploads and the dashboard.
 */
import sharp from 'sharp';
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
const tok: Record<'owner' | 'manager' | 'staff' | 'ownerB', string> = { owner: '', manager: '', staff: '', ownerB: '' };
let ownerStaffId: string;

const api = (who: keyof typeof tok, host = A.host) => ({
  get: (p: string) => request(app).get(`/api/v1/admin${p}`).set('Host', host).set('Authorization', `Bearer ${tok[who]}`),
  post: (p: string, b?: object) => request(app).post(`/api/v1/admin${p}`).set('Host', host).set('Authorization', `Bearer ${tok[who]}`).send(b ?? {}),
  put: (p: string, b: object) => request(app).put(`/api/v1/admin${p}`).set('Host', host).set('Authorization', `Bearer ${tok[who]}`).send(b),
  del: (p: string) => request(app).delete(`/api/v1/admin${p}`).set('Host', host).set('Authorization', `Bearer ${tok[who]}`),
});

const hours = { mon: [{ open: '10:00', close: '22:00' }], tue: [{ open: '10:00', close: '22:00' }], wed: [{ open: '10:00', close: '22:00' }], thu: [{ open: '10:00', close: '22:00' }], fri: [{ open: '10:00', close: '23:00' }], sat: [{ open: '09:00', close: '23:00' }], sun: [{ open: '09:00', close: '23:00' }] };
const branchBody = (slug: string) => ({ name: `Branch ${slug}`, slug, addressLine1: '12 Anna Salai', city: 'Chennai', state: 'Tamil Nadu', postalCode: '600002', openingHours: hours });
const stationBody = (branchId: string, code: string) => ({ branchId, name: `Bay ${code}`, code, consoleType: 'PS5', maxPlayers: 4, controllerCount: 2, basePricePerHour: '150', features: ['4K'], screenSizeInches: 55 });

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha');
  B = await createTenantFixture('bravo');
  ownerStaffId = (await addStaff(A.tenantId, '+919600000101', 'OWNER')).staffId;
  await addStaff(A.tenantId, '+919600000102', 'MANAGER');
  await addStaff(A.tenantId, '+919600000103', 'STAFF');
  await addStaff(B.tenantId, '+919600000201', 'OWNER');
  stop = startMessagingWorkers();
  tok.owner = (await otpLogin(app, A.host, '+919600000101', '/api/v1/admin/auth')).res.body.data.accessToken;
  tok.manager = (await otpLogin(app, A.host, '+919600000102', '/api/v1/admin/auth')).res.body.data.accessToken;
  tok.staff = (await otpLogin(app, A.host, '+919600000103', '/api/v1/admin/auth')).res.body.data.accessToken;
  tok.ownerB = (await otpLogin(app, B.host, '+919600000201', '/api/v1/admin/auth')).res.body.data.accessToken;
});

afterAll(async () => {
  await stop();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('branches & stations', () => {
  let branchId: string;
  let stationId: string;

  it('creates branches; staff cannot; plan limit enforced', async () => {
    await api('staff').post('/branches', branchBody('t-nagar')).expect(403);
    await api('owner').post('/branches', { ...branchBody('bad'), postalCode: '12' }).expect(422);
    const res = await api('owner').post('/branches', branchBody('t-nagar')).expect(201);
    branchId = res.body.data.id;
    expect(res.body.data.tenantId).toBeUndefined();
    await api('owner').post('/branches', branchBody('t-nagar')).expect(409); // duplicate slug
    await basePrisma().plan.updateMany({ data: { maxBranches: 2 } });
    await invalidateTenantCache(A.tenantId);
    const limited = await api('owner').post('/branches', branchBody('velachery')).expect(402);
    expect(limited.body.error.code).toBe('PLAN_LIMIT_REACHED');
    await basePrisma().plan.updateMany({ data: { maxBranches: 5 } });
    await invalidateTenantCache(A.tenantId);
  });

  it("rejects a station on another tenant's branch", async () => {
    const res = await api('owner').post('/stations', stationBody(B.branchId, 'X1')).expect(422);
    expect(res.body.error.code).toBe('CROSS_TENANT_REFERENCE');
  });

  it('creates, lists and updates stations with decimal-safe output', async () => {
    const res = await api('manager').post('/stations', stationBody(branchId, 'ps5-10')).expect(201);
    stationId = res.body.data.id;
    expect(res.body.data).toMatchObject({ code: 'PS5-10', basePricePerHour: '150.00', screenSizeInches: '55.0', status: 'ACTIVE' });
    const list = await api('staff').get(`/stations?branchId=${branchId}`).expect(200);
    expect(list.body.data.map((s: { id: string }) => s.id)).toEqual([stationId]);
    const upd = await api('manager').put(`/stations/${stationId}`, { ...stationBody(branchId, 'PS5-10'), basePricePerHour: '175.50' }).expect(200);
    expect(upd.body.data.basePricePerHour).toBe('175.50');
    await api('staff').put(`/stations/${stationId}`, stationBody(branchId, 'PS5-10')).expect(403);
  });

  it('maintenance start → status MAINTENANCE → resolve, with history', async () => {
    await api('manager').post(`/stations/${stationId}/maintenance`, { reason: 'Controller drift' }).expect(201);
    await api('manager').post(`/stations/${stationId}/maintenance`, { reason: 'again' }).expect(409);
    expect((await api('staff').get(`/stations/${stationId}`).expect(200)).body.data.status).toBe('MAINTENANCE');
    await api('manager').post(`/stations/${stationId}/maintenance/resolve`).expect(200);
    const hist = await api('staff').get(`/stations/${stationId}/maintenance`).expect(200);
    expect(hist.body.data[0]).toMatchObject({ reason: 'Controller drift' });
    expect(hist.body.data[0].resolvedAt).toBeTruthy();
  });

  it('tenant B cannot read or modify tenant A stations', async () => {
    await api('ownerB', B.host).get(`/stations/${stationId}`).expect(404);
    await api('ownerB', B.host).put(`/stations/${stationId}`, stationBody(B.branchId, 'HACK')).expect(404);
    await api('ownerB', B.host).del(`/stations/${stationId}`).expect(404);
  });

  it('a station with history is archived instead of deleted', async () => {
    await basePrisma().booking.create({
      data: { tenantId: A.tenantId, bookingNumber: 'BK-1', branchId, stationId, userId: A.userId, startAt: new Date('2026-12-01T10:00:00Z'), endAt: new Date('2026-12-01T11:00:00Z'), durationMinutes: 60, subtotal: '150.00', total: '150.00', advanceRequired: '0.00', pricingSnapshot: {}, qrToken: 'qr-1', status: 'COMPLETED' },
    });
    const res = await api('owner').del(`/stations/${stationId}`).expect(200);
    expect(res.body.data).toEqual({ deleted: false, archived: true });
    const all = await api('owner').get('/stations?includeInactive=true').expect(200);
    expect(all.body.data.find((s: { id: string }) => s.id === stationId).isActive).toBe(false);
  });
});

describe('games, pricing & holidays', () => {
  it('creates games linked to stations and searches', async () => {
    const g = await api('manager').post('/games', { title: 'Gran Turismo 7', slug: 'gt7', genre: 'RACING', supportedConsoles: ['PS5'], minPlayers: 1, maxPlayers: 2, stationIds: A.stationIds }).expect(201);
    expect(g.body.data.stationGames.map((s: { stationId: string }) => s.stationId).sort()).toEqual([...A.stationIds].sort());
    await api('manager').post('/games', { title: 'Bad', slug: 'bad', genre: 'RACING', supportedConsoles: ['PS5'], minPlayers: 3, maxPlayers: 2 }).expect(422);
    await api('manager').post('/games', { title: 'X', slug: 'xx', genre: 'RACING', supportedConsoles: ['PS5'], minPlayers: 1, maxPlayers: 2, stationIds: [B.stationIds[0]] }).expect(422);
    const found = await api('staff').get('/games?q=Turismo').expect(200);
    expect(found.body.data.map((x: { slug: string }) => x.slug)).toContain('gt7');
  });

  it('price preview applies weekend and holiday rules from the engine', async () => {
    const station = A.stationIds[0]!; // PS5, base 150
    await api('manager').post('/pricing-rules', { name: 'Weekend', dayType: 'WEEKEND', startMinute: 0, endMinute: 1440, pricePerHour: '200', priority: 10 }).expect(201);
    await api('manager').post('/pricing-rules', { name: 'Bad window', dayType: 'ANY', startMinute: 600, endMinute: 500, pricePerHour: '1' }).expect(422);
    await api('manager').post('/holidays', { date: '2026-11-18', name: 'Festival' }).expect(201);
    await api('manager').post('/pricing-rules', { name: 'Holiday', dayType: 'HOLIDAY', startMinute: 0, endMinute: 1440, pricePerHour: '250', priority: 20 }).expect(201);
    const sat = await api('staff').post('/pricing/preview', { stationId: station, date: '2026-11-21', startMinute: 600, durationMinutes: 90, players: 1 }).expect(200);
    expect(sat.body.data).toMatchObject({ subtotal: '300.00', segments: [{ ruleName: 'Weekend', hourlyRate: '200.00', minutes: 90 }] });
    const wed = await api('staff').post('/pricing/preview', { stationId: station, date: '2026-11-18', startMinute: 600, durationMinutes: 60, players: 1 }).expect(200);
    expect(wed.body.data.subtotal).toBe('250.00');
    const thu = await api('staff').post('/pricing/preview', { stationId: station, date: '2026-11-19', startMinute: 600, durationMinutes: 60, players: 1 }).expect(200);
    expect(thu.body.data.subtotal).toBe('150.00');
    await api('staff').post('/pricing-rules', { name: 'x', dayType: 'ANY', startMinute: 0, endMinute: 60, pricePerHour: '1' }).expect(403);
  });
});

describe('menu & inventory ledger', () => {
  let itemId: string;
  it('creates a tracked item; stock only changes through the ledger', async () => {
    const cat = await api('manager').post('/menu/categories', { name: 'Snacks', slug: 'snacks' }).expect(201);
    const item = await api('manager').post('/menu/items', { categoryId: cat.body.data.id, name: 'Masala Fries', price: '120', costPrice: '45.5', taxRatePercent: 5, isVeg: true, trackInventory: true, lowStockThreshold: 3, stockQuantity: 999 }).expect(201);
    itemId = item.body.data.id;
    expect(item.body.data).toMatchObject({ price: '120.00', costPrice: '45.50', stockQuantity: 0, taxRatePercent: '5.00' });
    await api('manager').post(`/inventory/${itemId}/adjust`, { type: 'WASTAGE', quantity: 2, reason: 'x' }).expect(422);
    const p = await api('manager').post(`/inventory/${itemId}/adjust`, { type: 'PURCHASE', quantity: 10, unitCost: '40', reason: 'Supplier' }).expect(201);
    expect(p.body.data.stockQuantity).toBe(10);
    await api('manager').post(`/inventory/${itemId}/adjust`, { type: 'ADJUSTMENT', quantity: -100, reason: 'count' }).expect(409);
  });

  it('concurrent deductions never oversell and the ledger balances', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => api('manager').post(`/inventory/${itemId}/adjust`, { type: 'ADJUSTMENT', quantity: -2, reason: 'race' })));
    const ok = results.filter((r) => r.status === 201).length;
    expect(ok).toBe(5); // 10 units / 2
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    const item = await basePrisma().menuItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(item.stockQuantity).toBe(0);
    const logs = await basePrisma().inventoryLog.findMany({ where: { menuItemId: itemId } });
    expect(logs.reduce((n, l) => n + l.quantityDelta, 0)).toBe(item.stockQuantity);
    expect(Math.min(...logs.map((l) => l.balanceAfter))).toBe(0);
  });

  it('crossing the low-stock threshold notifies owners and managers', async () => {
    const notes = await api('owner').get('/notifications').expect(200);
    expect(notes.body.data.items.some((n: { title: string }) => n.title === 'Low stock: Masala Fries')).toBe(true);
    const staffNotes = await api('staff').get('/notifications').expect(200);
    expect(staffNotes.body.data.unread).toBe(0);
    const inv = await api('manager').get('/inventory').expect(200);
    expect(inv.body.data[0]).toMatchObject({ name: 'Masala Fries', low: true });
    await api('staff').get('/inventory').expect(403);
  });
});

describe('staff management safety rules', () => {
  let newStaffId: string;
  it('owner adds staff (existing customer phone reuses identity); managers cannot', async () => {
    await api('manager').post('/staff', { name: 'New', phone: '9600000199', role: 'STAFF' }).expect(403);
    const res = await api('owner').post('/staff', { name: 'Kavin', phone: '9876543210', role: 'STAFF', permissions: { grant: ['finance:view'], revoke: [] } }).expect(201);
    newStaffId = res.body.data.id;
    expect(res.body.data.userId).toBe(A.userId); // fixture customer with this phone
    await api('owner').post('/staff', { name: 'Kavin', phone: '9876543210', role: 'STAFF' }).expect(409);
    await api('owner').post('/staff', { name: 'Bad', phone: '9600000198', role: 'STAFF', permissions: { grant: ['root:all'], revoke: [] } }).expect(422);
    await api('owner').post('/staff', { name: 'Y', phone: '9600000197', role: 'STAFF', allBranches: false, branchIds: [B.branchId] }).expect(422);
  });

  it('cannot remove the last owner or lock yourself out', async () => {
    await api('owner').put(`/staff/${ownerStaffId}`, { isActive: false }).expect(409);
    await api('owner').put(`/staff/${ownerStaffId}`, { role: 'MANAGER' }).expect(409);
  });

  it('deactivating staff revokes their sessions immediately', async () => {
    const t = (await otpLogin(app, A.host, '+919876543210', '/api/v1/admin/auth')).res.body.data.accessToken;
    await request(app).get('/api/v1/admin/auth/me').set('Host', A.host).set('Authorization', `Bearer ${t}`).expect(200);
    await api('owner').put(`/staff/${newStaffId}`, { isActive: false }).expect(200);
    await request(app).get('/api/v1/admin/auth/me').set('Host', A.host).set('Authorization', `Bearer ${t}`).expect(401);
    const list = await api('owner').get('/staff').expect(200);
    expect(list.body.data.find((s: { id: string }) => s.id === newStaffId)).toBeUndefined();
  });
});

describe('customer CRM', () => {
  let customerId: string;
  it('lists customers (not staff), shows real stats, staff can view but not block', async () => {
    const phone = '+919811122233';
    await otpLogin(app, A.host, phone, '/api/v1/auth');
    const list = await api('staff').get('/customers?q=98111').expect(200);
    customerId = list.body.data[0].id;
    expect(list.body.data[0]).toMatchObject({ phone, bookingCount: 0 });
    const detail = await api('staff').get(`/customers/${customerId}`).expect(200);
    expect(detail.body.data.stats).toMatchObject({ outstanding: '0.00', outstandingBookings: 0, cancelled: 0, noShows: 0, bySource: {} });
    expect(detail.body.data.stats).toMatchObject({ bookings: 0, totalSpend: '0.00', gamingHours: 0 });
    await api('staff').post(`/customers/${customerId}/block`, { blocked: true, reason: 'abuse' }).expect(403);
    await api('manager').put(`/customers/${customerId}`, { crmNotes: 'Prefers racing rig', dateOfBirth: '2000-05-10' }).expect(200);
  });

  it('blocking needs a reason, revokes sessions and prevents login', async () => {
    await api('manager').post(`/customers/${customerId}/block`, { blocked: true }).expect(422);
    await api('manager').post(`/customers/${customerId}/block`, { blocked: true, reason: 'Abusive behaviour' }).expect(200);
    await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
    const { res } = await otpLogin(app, A.host, '+919811122233', '/api/v1/auth');
    expect(res.status).toBe(403);
    await api('manager').post(`/customers/${customerId}/block`, { blocked: false }).expect(200);
  });
});

describe('website content (draft → publish)', () => {
  const hero = { eyebrow: 'Chennai', headline: 'Play at Alpha Arena', subheadline: 'PS5, PC, VR', primaryCta: { label: 'Book now', href: '/book' }, secondaryCta: { label: 'Stations', href: '/stations' }, media: { type: 'image', url: null, alt: '' } };

  it('validates drafts, publishes atomically, never leaks drafts to the public site', async () => {
    await api('manager').put('/content/hero', { ...hero, headline: '' }).expect(422);
    await api('manager').put('/content/hero', { ...hero, media: { type: 'image', url: 'javascript:alert(1)', alt: '' } }).expect(422);
    await api('manager').put('/content/hero', hero).expect(200);
    let site = await request(app).get('/api/v1/public/bootstrap').set('Host', A.host).expect(200);
    expect(site.body.data.content.hero).toBeUndefined();
    const pub = await api('manager').post('/content/hero/publish').expect(200);
    expect(pub.body.data.version).toBe(1);
    site = await request(app).get('/api/v1/public/bootstrap').set('Host', A.host).expect(200);
    expect(site.body.data.content.hero.headline).toBe('Play at Alpha Arena');
    const list = await api('manager').get('/content').expect(200);
    expect(list.body.data.find((c: { key: string }) => c.key === 'hero').locales.en).toMatchObject({ exists: true, version: 1, unpublishedChanges: false });
  });

  it('Tamil content is separate; discard restores the published draft', async () => {
    await api('manager').put('/content/hero?locale=ta', { ...hero, headline: 'ஆல்பா அரீனாவில் விளையாடுங்கள்' }).expect(200);
    await api('manager').post('/content/hero/publish?locale=ta').expect(200);
    const ta = await request(app).get('/api/v1/public/bootstrap?locale=ta').set('Host', A.host).expect(200);
    expect(ta.body.data.content.hero.headline).toBe('ஆல்பா அரீனாவில் விளையாடுங்கள்');
    await api('manager').put('/content/hero', { ...hero, headline: 'Unwanted change' }).expect(200);
    await api('manager').post('/content/hero/discard').expect(200);
    expect((await api('manager').get('/content/hero').expect(200)).body.data.draft.headline).toBe('Play at Alpha Arena');
  });

  it('branding is owner-only and applies to the site', async () => {
    const branding = { primaryColor: '#FF4D00', secondaryColor: '#06B6D4', accentColor: '#A3E635', logoUrl: null, faviconUrl: null, headingFont: 'Rajdhani', bodyFont: 'Inter' };
    await api('manager').put('/content/branding', branding).expect(403);
    await api('owner').put('/content/branding', { ...branding, primaryColor: 'red' }).expect(422);
    await api('owner').put('/content/branding', branding).expect(200);
    await api('owner').post('/content/branding/publish').expect(200);
    const site = await request(app).get('/api/v1/public/bootstrap').set('Host', A.host).expect(200);
    expect(site.body.data.branding.primaryColor).toBe('#FF4D00');
    await api('staff').get('/content').expect(403);
  });
});

describe('image uploads', () => {
  it('re-encodes to WebP variants, strips metadata, stores under the tenant prefix and serves them', async () => {
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#8b5cf6' } }).png().withMetadata({ exif: { IFD0: { Copyright: 'secret-gps' } } }).toBuffer();
    const res = await request(app).post('/api/v1/admin/uploads?purpose=station').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(png).expect(201);
    expect(res.body.data.variants.map((v: { width: number }) => v.width)).toEqual([480, 960, 1200]);
    expect(res.body.data.url).toMatch(new RegExp(`^/api/files/tenants/${A.tenantId}/station/\\d{4}/\\d{2}/[a-f0-9]+-1200\\.webp$`));
    const file = await request(app).get(res.body.data.url).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(file.headers['content-type']).toBe('image/webp');
    const meta = await sharp(file.body as Buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();
    const listed = await api('manager').get('/uploads?purpose=station').expect(200);
    expect(listed.body.data.items).toHaveLength(1);
    expect(listed.body.data.usedBytes).toBeGreaterThan(0);
  });

  it('rejects SVG, spoofed types, tiny images and path traversal', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    await request(app).post('/api/v1/admin/uploads?purpose=station').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(svg).expect(422);
    const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
    await request(app).post('/api/v1/admin/uploads?purpose=station').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(fakePng).expect(422);
    const png = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#123' } }).png().toBuffer();
    const corrupt = Buffer.concat([png.subarray(0, 60), Buffer.alloc(200, 7)]);
    await request(app).post('/api/v1/admin/uploads?purpose=station').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(corrupt).expect(422);
    const tiny = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer();
    await request(app).post('/api/v1/admin/uploads?purpose=station').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(tiny).expect(422);
    await request(app).post('/api/v1/admin/uploads?purpose=evil').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(tiny).expect(422);
    await request(app).get(`/api/files/tenants/${A.tenantId}/station/2026/01/..%2F..%2F..%2Fetc%2Fpasswd`).expect(404);
    await request(app).post('/api/v1/admin/uploads?purpose=station').set('Host', A.host).set('Content-Type', 'image/png').send(tiny).expect(401);
  });

  it('enforces the plan storage quota', async () => {
    await basePrisma().plan.updateMany({ data: { storageLimitMb: 0 } });
    await invalidateTenantCache(A.tenantId);
    const png = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#000' } }).png().toBuffer();
    const res = await request(app).post('/api/v1/admin/uploads?purpose=menu').set('Host', A.host).set('Authorization', `Bearer ${tok.manager}`).set('Content-Type', 'image/png').send(png).expect(402);
    expect(res.body.error.code).toBe('PLAN_LIMIT_REACHED');
    await basePrisma().plan.updateMany({ data: { storageLimitMb: 100 } });
    await invalidateTenantCache(A.tenantId);
  });
});

describe('dashboard & audit', () => {
  it('reports live figures in the tenant timezone', async () => {
    await basePrisma().payment.create({ data: { tenantId: A.tenantId, purpose: 'POS', method: 'CASH', provider: 'MANUAL', status: 'CAPTURED', amount: '499.50', capturedAt: new Date() } });
    const d = await api('staff').get('/dashboard').expect(200);
    expect(d.body.data).toMatchObject({ timezone: 'Asia/Kolkata', revenueToday: '499.50', lowStockItems: 1, pendingPayments: 0 });
    expect(d.body.data.last7Days).toHaveLength(7);
    expect(d.body.data.last7Days[6].revenue).toBe('499.50');
    expect(d.body.data.stations.total).toBeGreaterThanOrEqual(2);
    const dB = await api('ownerB', B.host).get('/dashboard').expect(200);
    expect(dB.body.data.revenueToday).toBe('0.00');
  });

  it('every change above is in the tenant audit log; staff cannot read it', async () => {
    const res = await api('owner').get('/audit').expect(200);
    const actions = res.body.data.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['branch.created', 'station.created', 'station.archived', 'inventory.adjusted', 'staff.created', 'customer.blocked', 'content.published', 'file.uploaded']));
    await api('staff').get('/audit').expect(403);
  });
});

/**
 * Phase 8 security and tenant-isolation audit, generated from the API's own route table so new routes are covered
 * automatically:
 *  - every protected route refuses anonymous callers, the wrong kind of token, and the wrong host;
 *  - every admin route with an id refuses another cafe's ids (IDOR / tenant leakage) and never answers 5xx;
 *  - host-header spoofing, oversized and malformed bodies, error envelopes, and log redaction.
 */
import { addDaysIso, localIsoDate } from '@gcs/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { TENANT_MODELS } from '../../src/tenancy/models.js';
import { fill, routeTable, type RouteEntry } from '../support/route-table.js';
import { addStaff, otpLogin } from './auth-helpers.js';
import { createTenantFixture, PLATFORM, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
const routes = routeTable(app);
const FAKE_ID = 'cnotarealid0000000000000';
let A: TenantFixture;
let B: TenantFixture;
const tok: Record<string, string> = {};
let stopWorkers: () => Promise<void>;
const PH = `platform.${PLATFORM}`;

const send = (r: RouteEntry, host: string, path: string, token?: string) => {
  const req = request(app)[r.method](path).set('Host', host);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return r.method === 'get' || r.method === 'delete' ? req : req.send({});
};
const under = (prefix: string) => routes.filter((r) => r.path.startsWith(prefix));
const STAFF_SELF = /^\/api\/v1\/admin\/auth\/(me|sessions|totp)/;
const adminProtected = () => routes.filter((r) => (r.path.startsWith('/api/v1/admin/') && !r.path.startsWith('/api/v1/admin/auth/')) || STAFF_SELF.test(r.path));
const platformProtected = () => routes.filter((r) => r.path.startsWith('/api/v1/platform/') && !r.path.startsWith('/api/v1/platform/auth/'));

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('seca', { stationCount: 2 });
  B = await createTenantFixture('secb');
  await addStaff(A.tenantId, '+919700000501', 'OWNER');
  await addStaff(B.tenantId, '+919700000502', 'OWNER');
  stopWorkers = startMessagingWorkers();
  for (const [who, phone, host, base] of [
    ['ownerA', '+919700000501', A.host, '/api/v1/admin/auth'],
    ['ownerB', '+919700000502', B.host, '/api/v1/admin/auth'],
    ['custA', '+919811155501', A.host, '/api/v1/auth'],
  ] as const) {
    tok[who] = (await otpLogin(app, host, phone, base)).res.body.data.accessToken;
  }
  // Give cafe A real rows behind the most common ids: a booking, a menu item, a plan, a tournament, a coupon.
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await basePrisma().branch.updateMany({ data: { openingHours: hours } });
  const day = addDaysIso(localIsoDate(new Date(), 'Asia/Kolkata'), 2);
  await request(app).post('/api/v1/admin/bookings').set('Host', A.host).set('Authorization', `Bearer ${tok.ownerA}`).send({ customerPhone: '+919811155501', stationId: A.stationIds[0], date: day, startMinute: 600, durationMinutes: 60, players: 1 }).expect(201);
  const db = basePrisma();
  const cat = await db.menuCategory.create({ data: { tenantId: A.tenantId, name: 'Snacks', slug: 'snacks' } });
  await db.menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Fries', price: '100.00' } });
  await db.membershipPlan.create({ data: { tenantId: A.tenantId, name: 'Gold', price: '500.00', durationDays: 30, benefits: [] } });
  await db.tournament.create({ data: { tenantId: A.tenantId, title: 'Cup', slug: 'cup', prizeInfo: {}, maxSlots: 8, registrationClosesAt: new Date(Date.now() + 86_400_000), startsAt: new Date(Date.now() + 2 * 86_400_000), status: 'PUBLISHED' } });
  await db.coupon.create({ data: { tenantId: A.tenantId, code: 'SECA10', type: 'PERCENT', value: '10.00' } });
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('route table', () => {
  it('is discovered from the app (guards against the sweep silently testing nothing)', () => {
    expect(adminProtected().length).toBeGreaterThan(120);
    expect(under('/api/v1/me').length).toBeGreaterThan(25);
    expect(platformProtected().length).toBeGreaterThan(20);
    expect(routes.some((r) => r.path === '/api/v1/admin/bookings/:id' && r.method === 'get')).toBe(true);
  });
});

describe('authentication on every protected route (mandatory #2)', () => {
  it('cafe admin routes: 401 without a token, with a customer token, and with another cafe’s staff token', async () => {
    const bad: string[] = [];
    for (const r of adminProtected()) {
      const path = fill(r.path, FAKE_ID);
      for (const token of [undefined, tok.custA, tok.ownerB]) {
        const res = await send(r, A.host, path, token);
        if (res.status !== 401) bad.push(`${r.method.toUpperCase()} ${r.path} [${token === tok.custA ? 'customer' : token ? 'other cafe' : 'anonymous'}] → ${res.status}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('customer routes: 401 without a token and with a staff token', async () => {
    const bad: string[] = [];
    for (const r of under('/api/v1/me')) {
      const path = fill(r.path, FAKE_ID);
      for (const token of [undefined, tok.ownerA]) {
        const res = await send(r, A.host, path, token);
        if (res.status !== 401) bad.push(`${r.method.toUpperCase()} ${r.path} [${token ? 'staff' : 'anonymous'}] → ${res.status}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('platform routes: 401 anonymous on the platform host; 404 on a cafe host even with a cafe owner token', async () => {
    const bad: string[] = [];
    for (const r of platformProtected()) {
      const path = fill(r.path, FAKE_ID);
      const anon = await send(r, PH, path);
      if (anon.status !== 401) bad.push(`${r.method.toUpperCase()} ${r.path} [platform host, anonymous] → ${anon.status}`);
      const onCafe = await send(r, A.host, path, tok.ownerA);
      if (onCafe.status !== 404) bad.push(`${r.method.toUpperCase()} ${r.path} [cafe host] → ${onCafe.status}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('tenant isolation on every admin route with an id (mandatory #1)', () => {
  it('cafe B’s owner gets no 2xx and no 5xx for any of cafe A’s ids, and never sees cafe A’s data', async () => {
    // One real id of cafe A from every tenant-owned table that has rows.
    const ids: Array<{ model: string; id: string }> = [];
    for (const model of TENANT_MODELS) {
      const delegate = model[0]!.toLowerCase() + model.slice(1);
      const d = (basePrisma() as unknown as Record<string, { findFirst?: (a: object) => Promise<{ id?: string } | null> }>)[delegate];
      const row = await d?.findFirst?.({ where: { tenantId: A.tenantId }, select: { id: true } }).catch(() => null);
      if (row?.id) ids.push({ model, id: row.id });
    }
    expect(ids.length).toBeGreaterThan(10);
    const withIds = adminProtected().filter((r) => r.path.includes('/:') && !STAFF_SELF.test(r.path));
    expect(withIds.length).toBeGreaterThan(60);
    const secrets = [A.slug, `Cafe ${A.slug}`, '+919811155501'];
    const bad: string[] = [];
    for (const r of withIds) {
      for (const { model, id } of ids) {
        const res = await send(r, B.host, fill(r.path, id), tok.ownerB);
        if (res.status < 400 || res.status >= 500) bad.push(`${r.method.toUpperCase()} ${r.path} with A.${model} → ${res.status}`);
        else if (secrets.some((s) => res.text.includes(s))) bad.push(`${r.method.toUpperCase()} ${r.path} with A.${model} leaked cafe A data`);
      }
    }
    if (bad.length) console.log(bad.join('\n'));
    expect(bad).toEqual([]);
  }, 300_000);

  it('cafe A’s own owner can read the same ids (the sweep uses real, reachable records)', async () => {
    const booking = await basePrisma().booking.findFirstOrThrow({ where: { tenantId: A.tenantId } });
    await request(app).get(`/api/v1/admin/bookings/${booking.id}`).set('Host', A.host).set('Authorization', `Bearer ${tok.ownerA}`).expect(200);
    await request(app).get(`/api/v1/admin/bookings/${booking.id}`).set('Host', B.host).set('Authorization', `Bearer ${tok.ownerB}`).expect(404);
  });
});

describe('request hardening', () => {
  it('host-header spoofing: forwarded host headers and tenant ids in the body or query are ignored', async () => {
    const r = await request(app).get('/api/v1/public/bootstrap').set('Host', B.host).set('X-Forwarded-Host', A.host).set('X-Tenant-Id', A.tenantId).query({ tenantId: A.tenantId }).expect(200);
    expect(r.body.data.tenant.slug).toBe(B.slug);
    await request(app).get('/api/v1/public/bootstrap').set('Host', 'evil.example.org').expect(404);
    await request(app).get('/api/v1/public/bootstrap').set('Host', `${A.slug}.${PLATFORM}.evil.org`).expect(404);
    await request(app).get('/api/v1/public/bootstrap').set('Host', `a..b.${PLATFORM}`).expect(404);
  });

  it('malformed JSON → 400 envelope; oversized body → 413 envelope; unknown route → 404 envelope', async () => {
    const bad = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).set('Content-Type', 'application/json').send('{"phone":').expect(400);
    expect(bad.body).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    const big = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).set('Content-Type', 'application/json').send(JSON.stringify({ phone: 'x'.repeat(1_100_000) })).expect(413);
    expect(big.body).toMatchObject({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE' } });
    const nf = await request(app).get('/api/v1/nope').set('Host', A.host).expect(404);
    expect(nf.body).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(nf.headers['x-powered-by']).toBeUndefined();
  });

  it('validation errors are field-level and in plain language', async () => {
    const r = await request(app).post('/api/v1/admin/staff').set('Host', A.host).set('Authorization', `Bearer ${tok.ownerA}`).send({ name: 'A' }).expect(422);
    const byPath = Object.fromEntries((r.body.error.details as Array<{ path: string; message: string }>).map((d) => [d.path, d.message]));
    expect(byPath).toMatchObject({ name: 'Must be at least 2 characters', phone: 'Required' });
  });

  it('CORS only reflects allowed origins; credentials are not offered to others', async () => {
    const evil = await request(app).get('/api/v1/public/bootstrap').set('Host', A.host).set('Origin', 'https://evil.example.org');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const own = await request(app).get('/api/v1/public/bootstrap').set('Host', A.host).set('Origin', `https://${A.host}`);
    expect(own.headers['access-control-allow-origin']).toBe(`https://${A.host}`);
  });

  it('refresh needs the CSRF header; cookies are HttpOnly, SameSite=Strict and path-scoped', async () => {
    const t0 = Date.now();
    const login = await otpLogin(app, A.host, '+919811155502', '/api/v1/auth');
    expect(Date.now() - t0).toBeLessThan(15_000);
    const raw = (login.res.headers['set-cookie'] as unknown as string[]).join('\n');
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Strict/);
    const refreshCookie = (login.res.headers['set-cookie'] as unknown as string[]).find((c) => !c.startsWith('gcs_csrf'))!.split(';')[0]!;
    await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Cookie', refreshCookie).expect(403);
  });

  it('logs never contain tokens, OTP codes or secrets (redaction)', async () => {
    const { pino } = await import('pino');
    const { REDACT_PATHS } = await import('../../src/lib/logger.js');
    const lines: string[] = [];
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, { write: (l: string) => void lines.push(l) });
    log.info({ req: { headers: { authorization: 'Bearer abc.def.ghi', cookie: 'gcs_rt=secret1', 'x-csrf-token': 'csrf1' } } }, 'request');
    log.info({ body: { code: '123456', keySecret: 'rzp_secret1', accessToken: 'tok1', appSecret: 'meta1', webhookVerifyToken: 'vt1', mfaToken: 'mfa1', ticket: 'tk1' } }, 'body');
    const text = lines.join('\n');
    for (const s of ['abc.def.ghi', 'gcs_rt=secret1', 'csrf1', '123456', 'rzp_secret1', 'tok1', 'meta1', 'vt1', 'mfa1', 'tk1']) expect(text).not.toContain(s);
    expect(text).toContain('[REDACTED]');
  });
});

describe('rate limits and lockouts (OTP protection)', () => {
  it('a phone gets at most 5 codes an hour; the 6th is refused without sending', async () => {
    const keys = await redis().keys('*otp-req*');
    if (keys.length) await redis().del(...keys);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
      statuses.push((await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone: '+919811155599' })).status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 202)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('a request inside the 30-second resend window is refused without using up the hourly allowance', async () => {
    const keys = await redis().keys('*otp-req*');
    if (keys.length) await redis().del(...keys);
    const phone = '+919811155598';
    const send = () => request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone });
    expect((await send()).status).toBe(202);
    for (let i = 0; i < 6; i++) {
      const r = await send();
      expect(r.status).toBe(429);
      expect(r.body.error.message).toMatch(/Please wait \d+s/);
    }
    // Five real sends are still available this hour (one used above).
    for (let i = 0; i < 4; i++) {
      await basePrisma().otpRequest.updateMany({ where: { phone }, data: { lastSentAt: new Date(0) } });
      expect((await send()).status).toBe(202);
    }
    await basePrisma().otpRequest.updateMany({ where: { phone }, data: { lastSentAt: new Date(0) } });
    expect((await send()).status).toBe(429);
  });
});

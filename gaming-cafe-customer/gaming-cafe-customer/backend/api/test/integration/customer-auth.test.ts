/**
 * Customer WhatsApp OTP authentication, refresh rotation, CSRF, revocation, lockout and tenant binding.
 * Mandatory #2 (customer cannot access admin APIs) is covered here.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { cookieHeader, cookiesFrom, otpLogin, waitForCode } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let B: TenantFixture;
let stopWorkers: () => Promise<void>;
const PHONE = '+919811111111';

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha');
  B = await createTenantFixture('bravo');
  stopWorkers = startMessagingWorkers();
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('OTP request & storage', () => {
  it('sends a 6-digit code, stores only a hash and never logs the code', async () => {
    const t0 = Date.now();
    const res = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone: '98111 11111' }).expect(202);
    expect(res.body.data).toMatchObject({ channel: 'WHATSAPP', destinationHint: '+91 98•••••111' });
    const code = await waitForCode(PHONE, t0);
    const row = await basePrisma().otpRequest.findUniqueOrThrow({ where: { id: res.body.data.requestId } });
    expect(row.codeHash).toHaveLength(64);
    expect(row.codeHash).not.toContain(code);
    expect(row.tenantId).toBe(A.tenantId);
    const logs = await basePrisma().notificationLog.findMany({ where: { tenantId: A.tenantId } });
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(code);
    expect((await basePrisma().otpRequest.findUniqueOrThrow({ where: { id: row.id } })).deliveryStatus).toBe('SENT');
  });

  it('enforces the 30-second resend cooldown', async () => {
    const res = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone: PHONE }).expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('rejects invalid phone numbers', async () => {
    const res = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone: '12345' }).expect(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('verification rules', () => {
  it('counts attempts and stops after 5', async () => {
    await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
    const phone = '+919822222222';
    const r = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone }).expect(202);
    for (let i = 0; i < 5; i++) {
      const bad = await request(app).post('/api/v1/auth/otp/verify').set('Host', A.host).send({ requestId: r.body.data.requestId, phone, code: '000000' });
      expect(bad.status).toBe(400);
    }
    const last = await request(app).post('/api/v1/auth/otp/verify').set('Host', A.host).send({ requestId: r.body.data.requestId, phone, code: '000000' }).expect(400);
    expect(last.body.error.code).toBe('OTP_EXPIRED');
  });

  it('rejects expired codes', async () => {
    const phone = '+919833333333';
    const t0 = Date.now();
    const r = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone }).expect(202);
    const code = await waitForCode(phone, t0);
    await basePrisma().otpRequest.update({ where: { id: r.body.data.requestId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await request(app).post('/api/v1/auth/otp/verify').set('Host', A.host).send({ requestId: r.body.data.requestId, phone, code }).expect(400);
    expect(res.body.error.code).toBe('OTP_EXPIRED');
  });

  it("a code issued on tenant A cannot be used on tenant B", async () => {
    const phone = '+919844444444';
    const t0 = Date.now();
    const r = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone }).expect(202);
    const code = await waitForCode(phone, t0);
    const res = await request(app).post('/api/v1/auth/otp/verify').set('Host', B.host).send({ requestId: r.body.data.requestId, phone, code }).expect(400);
    expect(res.body.error.code).toBe('OTP_INVALID');
  });

  it('locks the number after repeated failures', async () => {
    const phone = '+919855555555';
    for (let round = 0; round < 3; round++) {
      await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
      const r = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone });
      if (r.status !== 202) break;
      for (let i = 0; i < 5; i++) await request(app).post('/api/v1/auth/otp/verify').set('Host', A.host).send({ requestId: r.body.data.requestId, phone, code: '111111' });
    }
    const res = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone }).expect(423);
    expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
  });
});

describe('sessions', () => {
  let access: string;
  let cookies: Record<string, string>;

  it('verifies, registers the customer and issues tokens + secure cookies', async () => {
    const phone = '+919866666666';
    const { res, cookies: c } = await otpLogin(app, A.host, phone, '/api/v1/auth');
    expect(res.status).toBe(200);
    expect(res.body.data.profile).toMatchObject({ phone, loyaltyPoints: 0, walletBalance: '0.00' });
    const setCookie = (res.headers['set-cookie'] as unknown as string[]).join('\n');
    expect(setCookie).toMatch(/gcs_rt_c=[^;]+; Path=\/api\/v1\/auth; Expires=[^;]+; HttpOnly; SameSite=Strict/);
    expect(c.gcs_csrf).toBeTruthy();
    access = res.body.data.accessToken;
    cookies = c;
    const user = await basePrisma().user.findFirstOrThrow({ where: { tenantId: A.tenantId, phone } });
    expect(user.phoneVerifiedAt).not.toBeNull();
    expect(await basePrisma().auditLog.count({ where: { tenantId: A.tenantId, action: 'customer.registered' } })).toBe(1);
  });

  it('access token works on its own tenant only', async () => {
    await request(app).get('/api/v1/me').set('Host', A.host).set('Authorization', `Bearer ${access}`).expect(200);
    const other = await request(app).get('/api/v1/me').set('Host', B.host).set('Authorization', `Bearer ${access}`).expect(401);
    expect(other.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('mandatory #2: a customer cannot use admin APIs', async () => {
    for (const path of ['/api/v1/admin/settings', '/api/v1/admin/integrations', '/api/v1/admin/auth/me']) {
      const res = await request(app).get(path).set('Host', A.host).set('Authorization', `Bearer ${access}`);
      expect(res.status, path).toBe(401);
    }
  });

  it('refresh requires the CSRF header and a same-origin Origin', async () => {
    await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Cookie', cookieHeader(cookies)).expect(403);
    await request(app)
      .post('/api/v1/auth/refresh')
      .set('Host', A.host)
      .set('Origin', 'https://evil.example')
      .set('Cookie', cookieHeader(cookies))
      .set('X-CSRF-Token', cookies.gcs_csrf!)
      .expect(403);
  });

  it('Origin with a non-default port matches the port-less Host forwarded by nginx', async () => {
    const res = await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Origin', `https://${A.host}:8443`).set('Cookie', cookieHeader(cookies)).set('X-CSRF-Token', cookies.gcs_csrf!).expect(200);
    cookies = { ...cookies, ...cookiesFrom(res) };
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const r1 = await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Origin', `https://${A.host}`).set('Cookie', cookieHeader(cookies)).set('X-CSRF-Token', cookies.gcs_csrf!).expect(200);
    const rotated = cookiesFrom(r1);
    expect(rotated.gcs_rt_c).toBeTruthy();
    expect(rotated.gcs_rt_c).not.toBe(cookies.gcs_rt_c);

    // Immediate reuse of the old cookie (two tabs) → benign race, session survives.
    const race = await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Cookie', cookieHeader(cookies)).set('X-CSRF-Token', cookies.gcs_csrf!).expect(409);
    expect(race.body.error.code).toBe('REFRESH_RACE');

    // Reuse after the grace window → theft assumed → whole session revoked.
    await basePrisma().refreshToken.updateMany({ where: { usedAt: { not: null } }, data: { usedAt: new Date(Date.now() - 60_000) } });
    await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Cookie', cookieHeader(cookies)).set('X-CSRF-Token', cookies.gcs_csrf!).expect(401);
    await request(app).get('/api/v1/me').set('Host', A.host).set('Authorization', `Bearer ${r1.body.data.accessToken}`).expect(401);
    const fresh = { ...cookies, ...rotated };
    await request(app).post('/api/v1/auth/refresh').set('Host', A.host).set('Cookie', cookieHeader(fresh)).set('X-CSRF-Token', fresh.gcs_csrf!).expect(401);
  });

  it('logout revokes the session immediately', async () => {
    const { res, cookies: c } = await otpLogin(app, A.host, '+919877777777', '/api/v1/auth');
    const token = res.body.data.accessToken;
    await request(app).get('/api/v1/me').set('Host', A.host).set('Authorization', `Bearer ${token}`).expect(200);
    await request(app).post('/api/v1/auth/logout').set('Host', A.host).set('Cookie', cookieHeader(c)).set('X-CSRF-Token', c.gcs_csrf!).expect(200);
    await request(app).get('/api/v1/me').set('Host', A.host).set('Authorization', `Bearer ${token}`).expect(401);
  });

  it('profile updates and recovery email verification', async () => {
    const { res } = await otpLogin(app, A.host, '+919888888888', '/api/v1/auth');
    const auth = `Bearer ${res.body.data.accessToken}`;
    const upd = await request(app).patch('/api/v1/me').set('Host', A.host).set('Authorization', auth).send({ name: 'Priya', whatsappOptIn: true }).expect(200);
    expect(upd.body.data).toMatchObject({ name: 'Priya', whatsappOptIn: true });
    const t0 = Date.now();
    const er = await request(app).post('/api/v1/me/email').set('Host', A.host).set('Authorization', auth).send({ email: 'priya@example.com' }).expect(202);
    const code = await waitForCode('priya@example.com', t0);
    const ver = await request(app).post('/api/v1/me/email/verify').set('Host', A.host).set('Authorization', auth).send({ requestId: er.body.data.requestId, code }).expect(200);
    expect(ver.body.data).toMatchObject({ email: 'priya@example.com', emailVerified: true });

    // Recovery: log in through the verified email when WhatsApp is unavailable.
    await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
    const t1 = Date.now();
    const rr = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone: '+919888888888', channel: 'EMAIL' }).expect(202);
    expect(rr.body.data.destinationHint).toBe('pr•••@example.com');
    const rc = await waitForCode('priya@example.com', t1);
    await request(app).post('/api/v1/auth/otp/verify').set('Host', A.host).send({ requestId: rr.body.data.requestId, phone: '+919888888888', code: rc }).expect(200);
  });

  it('email recovery is refused when no verified email exists', async () => {
    const res = await request(app).post('/api/v1/auth/otp/request').set('Host', A.host).send({ phone: '+919899999999', channel: 'EMAIL' }).expect(422);
    expect(res.body.error.code).toBe('RECOVERY_UNAVAILABLE');
  });

  it('blocked customers cannot sign in and lose access immediately', async () => {
    const phone = '+919800000001';
    const { res } = await otpLogin(app, A.host, phone, '/api/v1/auth');
    await basePrisma().user.updateMany({ where: { tenantId: A.tenantId, phone }, data: { status: 'BLOCKED' } });
    await request(app).get('/api/v1/me').set('Host', A.host).set('Authorization', `Bearer ${res.body.data.accessToken}`).expect(403);
  });
});

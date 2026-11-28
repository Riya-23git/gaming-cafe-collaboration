/**
 * Staff authentication, backend RBAC (mandatory #3: staff cannot perform owner-only operations),
 * owner TOTP 2FA, tenant settings & encrypted integrations, plan feature flags.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { addStaff, noMessageFor, otpLogin, totpNow } from './auth-helpers.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let B: TenantFixture;
let stopWorkers: () => Promise<void>;
const OWNER = '+919700000001';
const MANAGER = '+919700000002';
const STAFF = '+919700000003';
let ownerToken: string;
let managerToken: string;
let staffToken: string;
let ownerStaffId: string;

const as = (token: string) => ({ Authorization: `Bearer ${token}`, Host: A.host });

const validSettings = {
  name: 'Alpha Arena',
  legalName: 'Alpha Arena Pvt Ltd',
  gstin: '33AAAAA0000A1Z5',
  defaultLocale: 'en',
  supportedLocales: ['en', 'ta'],
  booking: {
    slotIncrementMinutes: 30, holdMinutes: 10, minBookingMinutes: 60, maxBookingMinutes: 300, maxAdvanceDays: 14,
    advancePaymentPercent: 50, cancellationCutoffMinutes: 60, cancellationRefundPercent: 80, graceMinutes: 10, allowExtensions: true, maxExtensionMinutes: 60,
  },
};

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha');
  B = await createTenantFixture('bravo');
  ownerStaffId = (await addStaff(A.tenantId, OWNER, 'OWNER')).staffId;
  await addStaff(A.tenantId, MANAGER, 'MANAGER');
  await addStaff(A.tenantId, STAFF, 'STAFF');
  stopWorkers = startMessagingWorkers();
  ownerToken = (await otpLogin(app, A.host, OWNER, '/api/v1/admin/auth')).res.body.data.accessToken;
  managerToken = (await otpLogin(app, A.host, MANAGER, '/api/v1/admin/auth')).res.body.data.accessToken;
  staffToken = (await otpLogin(app, A.host, STAFF, '/api/v1/admin/auth')).res.body.data.accessToken;
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('staff sign-in', () => {
  it('returns role and effective permissions', async () => {
    const me = await request(app).get('/api/v1/admin/auth/me').set(as(staffToken)).expect(200);
    expect(me.body.data.role).toBe('STAFF');
    expect(me.body.data.permissions).toContain('pos:operate');
    expect(me.body.data.permissions).not.toContain('settings:manage');
  });

  it('unknown numbers get an identical response but no code is sent', async () => {
    const t0 = Date.now();
    const res = await request(app).post('/api/v1/admin/auth/otp/request').set('Host', A.host).send({ phone: '+919700000999' }).expect(202);
    expect(Object.keys(res.body.data).sort()).toEqual(['channel', 'destinationHint', 'expiresAt', 'requestId', 'resendAvailableAt']);
    expect(await noMessageFor('+919700000999', t0)).toBe(true);
  });

  it("a staff member of tenant A is not staff on tenant B", async () => {
    await request(app).get('/api/v1/admin/auth/me').set({ Authorization: `Bearer ${staffToken}`, Host: B.host }).expect(401);
  });

  it('a staff token is not a customer token', async () => {
    await request(app).get('/api/v1/me').set(as(staffToken)).expect(401);
  });
});

describe('mandatory #3: backend RBAC', () => {
  it('staff can read settings but not change them', async () => {
    await request(app).get('/api/v1/admin/settings').set(as(staffToken)).expect(200);
    const res = await request(app).put('/api/v1/admin/settings').set(as(staffToken)).send(validSettings).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('staff and managers cannot touch owner-only integrations or billing', async () => {
    for (const token of [staffToken, managerToken]) {
      await request(app).get('/api/v1/admin/integrations').set(as(token)).expect(403);
      await request(app).put('/api/v1/admin/integrations/razorpay').set(as(token)).send({ keyId: 'rzp_live_ABCDEFGH12', keySecret: 'secretsecret' }).expect(403);
      await request(app).get('/api/v1/admin/subscription').set(as(token)).expect(403);
      await request(app).put('/api/v1/admin/settings').set(as(token)).send(validSettings).expect(403);
    }
  });

  it('a permission revoked by the owner takes effect on the next request', async () => {
    const staff = await basePrisma().staff.findFirstOrThrow({ where: { tenantId: A.tenantId, role: 'STAFF' } });
    await basePrisma().staff.update({ where: { id: staff.id }, data: { permissions: { revoke: ['dashboard:view'] } } });
    await request(app).get('/api/v1/admin/settings').set(as(staffToken)).expect(403);
    await basePrisma().staff.update({ where: { id: staff.id }, data: { permissions: {} } });
  });

  it('owner updates settings: validated, audited, applied to the live site', async () => {
    await request(app).put('/api/v1/admin/settings').set(as(ownerToken)).send({ ...validSettings, booking: { ...validSettings.booking, minBookingMinutes: 45 } }).expect(422);
    const res = await request(app).put('/api/v1/admin/settings').set(as(ownerToken)).send(validSettings).expect(200);
    expect(res.body.data.booking.advancePaymentPercent).toBe(50);
    const site = await request(app).get('/api/v1/public/bootstrap').set('Host', A.host).expect(200);
    expect(site.body.data.tenant.name).toBe('Alpha Arena');
    expect(site.body.data.tenant.booking.maxBookingMinutes).toBe(300);
    const log = await basePrisma().auditLog.findFirstOrThrow({ where: { tenantId: A.tenantId, action: 'tenant.settings_updated' } });
    expect(log.actorType).toBe('STAFF');
    expect(log.actorId).toBe(ownerStaffId);
  });

  it('deactivating a staff member cuts access immediately', async () => {
    const extra = await addStaff(A.tenantId, '+919700000004', 'MANAGER');
    const token = (await otpLogin(app, A.host, '+919700000004', '/api/v1/admin/auth')).res.body.data.accessToken;
    await request(app).get('/api/v1/admin/settings').set(as(token)).expect(200);
    await basePrisma().staff.update({ where: { id: extra.staffId }, data: { isActive: false } });
    await request(app).get('/api/v1/admin/settings').set(as(token)).expect(401);
  });
});

describe('encrypted integrations', () => {
  it('stores secrets encrypted, returns them masked, keeps them on partial update', async () => {
    const token = 'EAAG-real-looking-meta-access-token-1234567890';
    await request(app).put('/api/v1/admin/integrations/whatsapp').set(as(ownerToken)).send({ phoneNumberId: '1234567890', businessAccountId: '9876543210', accessToken: token }).expect(200);
    const row = await basePrisma().tenantIntegration.findFirstOrThrow({ where: { tenantId: A.tenantId, provider: 'WHATSAPP_CLOUD' } });
    expect(row.secretsEnc).toMatch(/^v1\./);
    expect(row.secretsEnc).not.toContain(token);
    const got = await request(app).get('/api/v1/admin/integrations').set(as(ownerToken)).expect(200);
    expect(got.body.data.whatsapp.accessToken).toBe('EAAG••••7890');
    expect(JSON.stringify(got.body)).not.toContain(token);
    await request(app).put('/api/v1/admin/integrations/whatsapp').set(as(ownerToken)).send({ phoneNumberId: '1234567891', businessAccountId: '9876543210' }).expect(200);
    const again = await request(app).get('/api/v1/admin/integrations').set(as(ownerToken)).expect(200);
    expect(again.body.data.whatsapp).toMatchObject({ phoneNumberId: '1234567891', accessToken: 'EAAG••••7890' });
    const audit = await basePrisma().auditLog.findMany({ where: { tenantId: A.tenantId, action: 'integration.whatsapp_saved' } });
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it('rejects malformed Razorpay keys', async () => {
    await request(app).put('/api/v1/admin/integrations/razorpay').set(as(ownerToken)).send({ keyId: 'not-a-key', keySecret: 'x' }).expect(422);
  });

  it('subscription view shows plan limits and usage', async () => {
    const res = await request(app).get('/api/v1/admin/subscription').set(as(ownerToken)).expect(200);
    expect(res.body.data.limits.maxBranches).toBe(5);
    expect(res.body.data.usage).toMatchObject({ branches: 1, stations: 2 });
  });
});

describe('mandatory #13: WhatsApp failures are logged and recoverable', () => {
  it('uses the configured Meta provider, retries, logs every attempt and exposes FAILED status', async () => {
    // WhatsApp credentials were saved above, so delivery now goes to the real Graph API (unreachable here).
    await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
    const req = await request(app).post('/api/v1/admin/auth/otp/request').set('Host', A.host).send({ phone: MANAGER }).expect(202);
    const id = req.body.data.requestId;
    const deadline = Date.now() + 20_000;
    let status = 'QUEUED';
    while (Date.now() < deadline && status !== 'FAILED') {
      await new Promise((r) => setTimeout(r, 250));
      status = (await request(app).get(`/api/v1/admin/auth/otp/${id}/status`).query({ phone: MANAGER }).set('Host', A.host)).body.data.status;
    }
    expect(status).toBe('FAILED');
    const logs = await basePrisma().notificationLog.findMany({ where: { tenantId: A.tenantId, recipient: MANAGER, status: 'FAILED' }, orderBy: { attempt: 'asc' } });
    expect(logs.map((l) => l.attempt)).toEqual([1, 2, 3]);
    expect(logs[0]!.error).toMatch(/WhatsApp/);
    // Recovery: after disabling the broken integration (dev/test) the next request is delivered again.
    await basePrisma().tenantIntegration.updateMany({ where: { tenantId: A.tenantId, provider: 'WHATSAPP_CLOUD' }, data: { status: 'DISABLED' } });
  }, 30_000);
});

describe('owner TOTP two-factor', () => {
  let secret: string;
  it('enrols, revokes other sessions, then requires the second factor', async () => {
    await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } }); // skip the 30 s resend cooldown
    const otherSession = (await otpLogin(app, A.host, OWNER, '/api/v1/admin/auth')).res.body.data.accessToken;
    const setup = await request(app).post('/api/v1/admin/auth/totp/setup').set(as(ownerToken)).expect(200);
    secret = setup.body.data.secret;
    expect(setup.body.data.otpauthUrl).toContain('otpauth://totp/');
    await request(app).post('/api/v1/admin/auth/totp/enable').set(as(ownerToken)).send({ code: '000000' }).expect(400);
    const en = await request(app).post('/api/v1/admin/auth/totp/enable').set(as(ownerToken)).send({ code: totpNow(secret) }).expect(200);
    expect(en.body.data.otherSessionsRevoked).toBeGreaterThanOrEqual(1);
    await request(app).get('/api/v1/admin/auth/me').set(as(otherSession)).expect(401);
    await request(app).get('/api/v1/admin/auth/me').set(as(ownerToken)).expect(200); // current session stays
    const db = await basePrisma().staff.findUniqueOrThrow({ where: { id: ownerStaffId } });
    expect(db.totpSecretEnc).not.toContain(secret);
  });

  it('login now returns an MFA challenge; wrong code fails; replay is rejected', async () => {
    await basePrisma().otpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
    const { res } = await otpLogin(app, A.host, OWNER, '/api/v1/admin/auth');
    expect(res.body.data.mfa).toBe('totp');
    expect(res.body.data.accessToken).toBeUndefined();
    const mfaToken = res.body.data.mfaToken;
    await request(app).post('/api/v1/admin/auth/mfa').set('Host', A.host).send({ mfaToken, code: '123456' }).expect(400);
    const code = totpNow(secret, 1); // next step (current one was consumed during enable)
    const ok = await request(app).post('/api/v1/admin/auth/mfa').set('Host', A.host).send({ mfaToken, code }).expect(200);
    expect(ok.body.data.profile.totpEnabled).toBe(true);
    const replay = await request(app).post('/api/v1/admin/auth/mfa').set('Host', A.host).send({ mfaToken, code }).expect(400);
    expect(replay.body.error.code).toBe('OTP_INVALID');
    // MFA token is tenant-bound
    await request(app).post('/api/v1/admin/auth/mfa').set('Host', B.host).send({ mfaToken, code: totpNow(secret, 1) }).expect(401);
  });
});

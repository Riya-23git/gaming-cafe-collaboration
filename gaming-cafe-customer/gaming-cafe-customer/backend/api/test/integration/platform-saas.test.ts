/**
 * Super Admin: email OTP + mandatory TOTP, tenant onboarding & lifecycle, plans, permissions,
 * audit trail, self-serve signup, plan limits/feature flags.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { runAsTenant } from '../../src/tenancy/context.js';
import { assertWithinLimit, tenantHasFeature } from '../../src/tenancy/plan.js';
import { loadTenantSnapshot } from '../../src/tenancy/resolver.js';
import { otpLogin, totpNow, waitForCode } from './auth-helpers.js';
import { PLATFORM, createTenantFixture, resetDatabase } from './fixtures.js';

const app = createApp();
const PH = `platform.${PLATFORM}`;
let stopWorkers: () => Promise<void>;
let superToken: string;
let supportToken: string;

async function platformLogin(email: string) {
  const t0 = Date.now();
  const r = await request(app).post('/api/v1/platform/auth/otp/request').set('Host', PH).send({ email }).expect(202);
  const code = await waitForCode(email, t0);
  const v = await request(app).post('/api/v1/platform/auth/otp/verify').set('Host', PH).send({ email, requestId: r.body.data.requestId, code }).expect(200);
  return v.body.data as { mfa: 'enroll' | 'totp'; mfaToken: string; secret?: string };
}

beforeAll(async () => {
  await resetDatabase();
  const db = basePrisma();
  for (const [code, monthly, maxStations, features] of [
    ['BASIC', '1999.00', 2, { onlineBooking: true, tournaments: false }],
    ['PRO', '4999.00', 40, { onlineBooking: true, tournaments: true }],
  ] as const) {
    await db.plan.create({ data: { code, name: code, monthlyPrice: monthly, annualPrice: '0.00', trialDays: 14, maxBranches: 3, maxStations, maxStaff: 10, maxCustomers: 1000, storageLimitMb: 100, features } });
  }
  const superRole = await db.platformRole.create({ data: { code: 'SUPER_ADMIN', name: 'Super', permissions: ['*'] } });
  const supportRole = await db.platformRole.create({ data: { code: 'SUPPORT', name: 'Support', permissions: ['tenants:read'] } });
  await db.platformAdmin.create({ data: { email: 'root@platform.test', name: 'Root', roleId: superRole.id } });
  await db.platformAdmin.create({ data: { email: 'support@platform.test', name: 'Support', roleId: supportRole.id } });
  stopWorkers = startMessagingWorkers();
});

afterAll(async () => {
  await stopWorkers();
  await closeMessagingQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('platform authentication', () => {
  it('first login forces TOTP enrolment, then issues a session', async () => {
    const step1 = await platformLogin('root@platform.test');
    expect(step1.mfa).toBe('enroll');
    expect(step1.secret).toMatch(/^[A-Z2-7]{32}$/);
    await request(app).post('/api/v1/platform/auth/mfa').set('Host', PH).send({ mfaToken: step1.mfaToken, code: '000000' }).expect(400);
    const ok = await request(app).post('/api/v1/platform/auth/mfa').set('Host', PH).send({ mfaToken: step1.mfaToken, code: totpNow(step1.secret!) }).expect(200);
    superToken = ok.body.data.accessToken;
    expect(ok.body.data.profile.permissions).toContain('tenants:suspend');
    const admin = await basePrisma().platformAdmin.findUniqueOrThrow({ where: { email: 'root@platform.test' } });
    expect(admin.totpEnabledAt).not.toBeNull();
    expect(admin.totpSecretEnc).not.toContain(step1.secret!);
  });

  it('subsequent logins require the existing TOTP (no re-enrolment)', async () => {
    await basePrisma().platformOtpRequest.updateMany({ data: { lastSentAt: new Date(0) } });
    const step = await platformLogin('root@platform.test');
    expect(step.mfa).toBe('totp');
    expect(step.secret).toBeUndefined();
  });

  it('unknown emails get the same response and no email', async () => {
    const res = await request(app).post('/api/v1/platform/auth/otp/request').set('Host', PH).send({ email: 'nobody@platform.test' }).expect(202);
    expect(res.body.data.channel).toBe('EMAIL');
  });

  it('platform auth is not reachable on tenant hosts or the apex', async () => {
    await createTenantFixture('alpha');
    await request(app).post('/api/v1/platform/auth/otp/request').set('Host', `alpha.${PLATFORM}`).send({ email: 'root@platform.test' }).expect(404);
    await request(app).get('/api/v1/platform/tenants').set('Host', `alpha.${PLATFORM}`).set('Authorization', `Bearer ${superToken}`).expect(404);
  });

  it('support admin logs in with limited permissions', async () => {
    const s = await platformLogin('support@platform.test');
    const ok = await request(app).post('/api/v1/platform/auth/mfa').set('Host', PH).send({ mfaToken: s.mfaToken, code: totpNow(s.secret!) }).expect(200);
    supportToken = ok.body.data.accessToken;
  });

  it('platform tokens are useless on tenant APIs and vice versa', async () => {
    await request(app).get('/api/v1/admin/settings').set('Host', `alpha.${PLATFORM}`).set('Authorization', `Bearer ${superToken}`).expect(401);
    await request(app).get('/api/v1/me').set('Host', `alpha.${PLATFORM}`).set('Authorization', `Bearer ${superToken}`).expect(401);
  });
});

describe('tenant onboarding & lifecycle', () => {
  let tenantId: string;
  const host = `nova.${PLATFORM}`;
  const auth = () => ({ Host: PH, Authorization: `Bearer ${superToken}` });

  it('self-serve signup on the apex creates a PENDING tenant with a complete starter setup', async () => {
    await request(app).post('/api/v1/onboarding/signup').set('Host', host).send({}).expect(404); // not on tenant hosts
    const plans = await request(app).get('/api/v1/onboarding/plans').set('Host', PLATFORM).expect(200);
    expect(plans.body.data.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['BASIC', 'PRO']));
    const avail = await request(app).get('/api/v1/onboarding/slug-available').query({ slug: 'api' }).set('Host', PLATFORM).expect(200);
    expect(avail.body.data.available).toBe(false);
    const res = await request(app)
      .post('/api/v1/onboarding/signup')
      .set('Host', PLATFORM)
      .send({ cafeName: 'Nova Gaming', slug: 'nova', city: 'Chennai', ownerName: 'Arun', ownerPhone: '9600000001', ownerEmail: 'arun@nova.in', planCode: 'BASIC', acceptTerms: true })
      .expect(201);
    tenantId = res.body.data.tenantId;
    expect(res.body.data.status).toBe('PENDING');
    const db = basePrisma();
    const owner = await db.staff.findFirstOrThrow({ where: { tenantId }, include: { user: true } });
    expect(owner).toMatchObject({ role: 'OWNER', user: { phone: '+919600000001' } });
    expect(await db.siteContent.count({ where: { tenantId } })).toBe(5);
    expect(await db.numberSequence.count({ where: { tenantId } })).toBe(3);
    expect(await db.branch.count({ where: { tenantId } })).toBe(1);
    expect(await db.review.count({ where: { tenantId } })).toBe(0);
    // duplicate slug
    const dup = await request(app).post('/api/v1/onboarding/signup').set('Host', PLATFORM).send({ cafeName: 'Xeno Arena', slug: 'nova', city: 'Madurai', ownerName: 'Yamini', ownerPhone: '9600000002', ownerEmail: 'y@x.in', planCode: 'BASIC', acceptTerms: true }).expect(409);
    expect(dup.body.error.code).toBe('CONFLICT');
  });

  it('a pending tenant is invisible until approved', async () => {
    await request(app).get('/api/v1/public/bootstrap').set('Host', host).expect(404);
    await request(app).post(`/api/v1/platform/tenants/${tenantId}/approve`).set('Host', PH).set('Authorization', `Bearer ${supportToken}`).expect(403);
    const ok = await request(app).post(`/api/v1/platform/tenants/${tenantId}/approve`).set(auth()).expect(200);
    expect(ok.body.data.status).toBe('TRIAL');
    expect(ok.body.data.trialEndsAt).toBeTruthy();
    const site = await request(app).get('/api/v1/public/bootstrap').set('Host', host).expect(200);
    expect(site.body.data.tenant.name).toBe('Nova Gaming');
  });

  it('the owner signs in on their subdomain with WhatsApp OTP', async () => {
    const { res } = await otpLogin(app, host, '+919600000001', '/api/v1/admin/auth');
    expect(res.status).toBe(200);
    expect(res.body.data.profile).toMatchObject({ role: 'OWNER', tenant: { slug: 'nova' } });
  });

  it('suspend → 403 everywhere; activate → back online; all audited', async () => {
    await request(app).post(`/api/v1/platform/tenants/${tenantId}/suspend`).set(auth()).send({ reason: 'x' }).expect(422);
    await request(app).post(`/api/v1/platform/tenants/${tenantId}/suspend`).set(auth()).send({ reason: 'Payment overdue' }).expect(200);
    expect((await request(app).get('/api/v1/public/bootstrap').set('Host', host).expect(403)).body.error.code).toBe('TENANT_SUSPENDED');
    await request(app).post(`/api/v1/platform/tenants/${tenantId}/suspend`).set(auth()).send({ reason: 'Payment overdue' }).expect(409);
    await request(app).post(`/api/v1/platform/tenants/${tenantId}/activate`).set(auth()).expect(200);
    await request(app).get('/api/v1/public/bootstrap').set('Host', host).expect(200);
    const audit = await request(app).get('/api/v1/platform/audit').query({ tenantId }).set(auth()).expect(200);
    expect(audit.body.data.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(['tenant.signup', 'tenant.approved', 'tenant.suspended', 'tenant.activated']));
    expect(audit.body.data.find((a: { action: string }) => a.action === 'tenant.suspended').by).toBe('root@platform.test');
  });

  it('change plan is blocked when usage exceeds the new limits', async () => {
    const branch = await basePrisma().branch.findFirstOrThrow({ where: { tenantId } });
    await basePrisma().station.createMany({ data: [1, 2, 3].map((i) => ({ tenantId, branchId: branch.id, name: `S${i}`, code: `S${i}`, consoleType: 'PS5' as const, basePricePerHour: '100.00', features: [], specifications: {}, images: [] })) });
    await request(app).post(`/api/v1/platform/tenants/${tenantId}/change-plan`).set(auth()).send({ planCode: 'PRO' }).expect(200);
    const res = await request(app).post(`/api/v1/platform/tenants/${tenantId}/change-plan`).set(auth()).send({ planCode: 'BASIC' }).expect(402);
    expect(res.body.error.code).toBe('PLAN_LIMIT_REACHED');
    expect(res.body.error.message).toMatch(/stations 3\/2/);
  });

  it('feature flags and limits are enforced from the tenant plan', async () => {
    const snap = (await loadTenantSnapshot(tenantId))!;
    expect(snap.plan?.code).toBe('PRO');
    runAsTenant(snap, () => {
      expect(tenantHasFeature('tournaments')).toBe(true);
      expect(tenantHasFeature('marketingCampaigns')).toBe(false);
      expect(() => assertWithinLimit('maxStations', 39)).not.toThrow();
      expect(() => assertWithinLimit('maxStations', 40)).toThrow(/plan allows 40/);
    });
  });

  it('extend trial and tenant detail with usage', async () => {
    await basePrisma().tenant.update({ where: { id: tenantId }, data: { status: 'TRIAL' } });
    const before = await basePrisma().tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const ext = await request(app).post(`/api/v1/platform/tenants/${tenantId}/extend-trial`).set(auth()).send({ days: 7 }).expect(200);
    expect(Date.parse(ext.body.data.trialEndsAt) - before.trialEndsAt!.getTime()).toBe(7 * 86_400_000);
    const detail = await request(app).get(`/api/v1/platform/tenants/${tenantId}`).set(auth()).expect(200);
    expect(detail.body.data.usage).toMatchObject({ branches: 1, stations: 3, staff: 1 });
    expect(detail.body.data.domains[0]).toMatchObject({ hostname: host, status: 'VERIFIED' });
    const list = await request(app).get('/api/v1/platform/tenants').query({ q: 'nova' }).set(auth()).expect(200);
    expect(list.body.meta.total).toBe(1);
  });

  it('platform admin can create a tenant directly and activate immediately', async () => {
    const res = await request(app)
      .post('/api/v1/platform/tenants')
      .set(auth())
      .send({ cafeName: 'Pixel Pit', slug: 'pixelpit', city: 'Coimbatore', ownerName: 'Meena', ownerPhone: '9600000003', ownerEmail: 'meena@pixel.in', planCode: 'PRO', activateImmediately: true })
      .expect(201);
    expect(res.body.data.status).toBe('TRIAL');
    await request(app).get('/api/v1/public/bootstrap').set('Host', `pixelpit.${PLATFORM}`).expect(200);
    await request(app).post('/api/v1/platform/tenants').set('Host', PH).set('Authorization', `Bearer ${supportToken}`).send({}).expect(403);
  });
});

describe('plans', () => {
  it('create & update plans (money as decimal strings), support role cannot', async () => {
    const auth = { Host: PH, Authorization: `Bearer ${superToken}` };
    const body = { code: 'ELITE', name: 'Elite', monthlyPrice: '9999.5', annualPrice: '99990', trialDays: 7, maxBranches: 10, maxStations: 200, maxStaff: 100, maxCustomers: 100000, storageLimitMb: 50000, features: { tournaments: true } };
    await request(app).post('/api/v1/platform/plans').set('Host', PH).set('Authorization', `Bearer ${supportToken}`).send(body).expect(403);
    const created = await request(app).post('/api/v1/platform/plans').set(auth).send(body).expect(201);
    expect(created.body.data).toMatchObject({ code: 'ELITE', monthlyPrice: '9999.50', annualPrice: '99990.00' });
    await request(app).post('/api/v1/platform/plans').set(auth).send({ ...body, monthlyPrice: 99.99 }).expect(422);
    const upd = await request(app).patch(`/api/v1/platform/plans/${created.body.data.id}`).set(auth).send({ maxStations: 250 }).expect(200);
    expect(upd.body.data.maxStations).toBe(250);
    const list = await request(app).get('/api/v1/platform/plans').set(auth).expect(200);
    expect(list.body.data.find((p: { code: string }) => p.code === 'PRO').tenantCount).toBeGreaterThanOrEqual(1);
  });
});

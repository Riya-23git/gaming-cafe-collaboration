/**
 * Phase 7 against a real MariaDB + Redis (+ the local Razorpay double):
 * memberships (wallet purchase, included hours in quotes and bookings, hours returned on cancel, expiry reminder),
 * tournaments (wallet entry, capacity → waitlist, cancel with refund + slot-open notice), referrals, waitlist,
 * marketing (templates, consented audiences, campaigns, birthday offers, consent re-check at delivery),
 * the WhatsApp webhook (signature, monotonic delivery statuses, STOP opt-out), food-ready notices, CRM segments + CSV,
 * advanced reports (comparison, CSV/XLSX/PDF, feature + permission gates), custom domains (DNS verification,
 * routing, TLS ask, loss of verification), SaaS billing (checkout, signed webhooks, duplicates, grace → suspension,
 * billing-only access, reactivation), support access (impersonation), platform analytics and admin management.
 */
import { createHmac } from 'node:crypto';
import { addDaysIso, localIsoDate } from '@gcs/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis, redis } from '../../src/lib/redis.js';
import { resetBirthdayThrottle, runBookingMaintenance } from '../../src/modules/booking/maintenance.js';
import { maybeRewardReferral } from '../../src/modules/growth/referrals.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { saveIntegration } from '../../src/modules/messaging/integrations.js';
import { readDevOutbox } from '../../src/modules/messaging/providers.js';
import { DEFAULT_WHATSAPP_TEMPLATES } from '../../src/modules/onboarding/defaults.js';
import { setCertProbe, setDnsLookup } from '../../src/modules/platform/domains.js';
import { runAsTenant } from '../../src/tenancy/context.js';
import { invalidateTenantCache, loadTenantSnapshot } from '../../src/tenancy/resolver.js';
import { RazorpayMock } from '../support/razorpay-mock.js';
import { addStaff, otpLogin, totpNow, waitForCode } from './auth-helpers.js';
import { PLATFORM, createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

// The platform's own Razorpay account (PLATFORM_RAZORPAY_*, BILLING_GRACE_DAYS=3) is set in vitest.config.ts.

const app = createApp();
const rz = new RazorpayMock();
const TZ = 'Asia/Kolkata';
const PH = `platform.${PLATFORM}`;
let A: TenantFixture;
let B: TenantFixture;
let stopWorkers: () => Promise<void>;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let keyN = 0;
const key = () => `growth-key-${Date.now()}-${keyN++}`;
const day = (n: number) => addDaysIso(localIsoDate(new Date(), TZ), n);
const db = () => basePrisma();

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const call = (host: string, token: string | undefined, method: Method, path: string, body?: object, headers: Record<string, string> = {}) => {
  const r = request(app)[method](path).set('Host', host);
  if (token) r.set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
};
const me = (who: string, method: Method, path: string, body?: object, headers?: Record<string, string>) => call(A.host, tok[who], method, `/api/v1/me${path}`, body, headers);
const admin = (who: string, method: Method, path: string, body?: object, headers?: Record<string, string>) => call(A.host, tok[who], method, `/api/v1/admin${path}`, body, headers);
const platform = (method: Method, path: string, body?: object, token = tok.root) => call(PH, token, method, `/api/v1/platform${path}`, body);
const asA = async <T>(fn: () => Promise<T>) => runAsTenant((await loadTenantSnapshot(A.tenantId))!, fn);
const slot = (stationIdx: number, date: string, startMinute: number, durationMinutes = 60, extra: object = {}) => ({ stationId: A.stationIds[stationIdx]!, date, startMinute, durationMinutes, players: 1, ...extra });
const outboxFor = async (phone: string, after: number) => (await readDevOutbox()).filter((m) => m.to === phone && Date.parse(m.at) >= after - 5);
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 60));
  }
}
/** Test setup credit that keeps the wallet ledger consistent (the integrity audit at the end checks it). */
async function creditWallet(userId: string, amount: string) {
  const u = await db().user.update({ where: { id: userId }, data: { walletBalance: { increment: amount } } });
  await db().walletTransaction.create({ data: { tenantId: u.tenantId, userId, type: 'ADJUST', amount, balanceAfter: u.walletBalance, reason: 'test setup', idempotencyKey: `setup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` } });
}
const allFeatures = { onlineBooking: true, tournaments: true, memberships: true, customDomain: true, advancedReports: true, marketingCampaigns: true };

beforeEach(async () => {
  const keys = await redis().keys('*:rl:*');
  if (keys.length) await redis().del(...keys);
});

beforeAll(async () => {
  await resetDatabase();
  await rz.start(4599);
  rz.alsoAccept.push(['rzp_test_platform', 'platform_secret_platform_secret']);
  A = await createTenantFixture('grow', { stationCount: 3 });
  B = await createTenantFixture('growb');
  const pro = await db().plan.create({ data: { code: 'PRO', name: 'Pro', monthlyPrice: '2999.00', annualPrice: '29990.00', maxBranches: 3, maxStations: 20, maxStaff: 10, maxCustomers: 5000, storageLimitMb: 500, features: allFeatures, razorpayPlanIdMonthly: 'plan_pro_m', razorpayPlanIdAnnual: 'plan_pro_y', sortOrder: 2 } });
  await db().plan.create({ data: { code: 'MINI', name: 'Mini', monthlyPrice: '999.00', annualPrice: '9990.00', maxBranches: 1, maxStations: 1, maxStaff: 2, maxCustomers: 500, storageLimitMb: 100, features: { onlineBooking: true }, razorpayPlanIdMonthly: 'plan_mini_m', sortOrder: 1 } });
  await db().tenant.update({ where: { id: A.tenantId }, data: { planId: pro.id, birthdayOfferPercent: 20, referralReferrerPoints: 100, referralRefereePoints: 50 } });
  await db().tenantSubscription.create({ data: { tenantId: A.tenantId, planId: pro.id, status: 'TRIALING', trialEndsAt: new Date(Date.now() + 5 * 86_400_000) } });
  await invalidateTenantCache(A.tenantId);
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]]));
  await db().branch.updateMany({ data: { openingHours: hours } });
  await db().notificationTemplate.createMany({ data: DEFAULT_WHATSAPP_TEMPLATES.map((t) => ({ tenantId: A.tenantId, key: t.key, category: t.category, body: t.body, variables: [...t.variables], channel: 'WHATSAPP' as const, locale: 'en', providerTemplateName: t.key })) });
  await asA(() => saveIntegration('RAZORPAY', { keyId: rz.keyId }, { keySecret: rz.keySecret, webhookSecret: rz.webhookSecret }));
  await addStaff(A.tenantId, '+919700000301', 'OWNER');
  await addStaff(A.tenantId, '+919700000302', 'STAFF');
  await addStaff(B.tenantId, '+919700000303', 'OWNER');
  await db().staff.updateMany({ data: { allBranches: true } });
  stopWorkers = startMessagingWorkers();
  for (const [who, phone, host, base] of [
    ['c1', '+919811100001', A.host, '/api/v1/auth'],
    ['c2', '+919811100002', A.host, '/api/v1/auth'],
    ['c3', '+919811100003', A.host, '/api/v1/auth'],
    ['c4', '+919811100004', A.host, '/api/v1/auth'],
    ['owner', '+919700000301', A.host, '/api/v1/admin/auth'],
    ['staff', '+919700000302', A.host, '/api/v1/admin/auth'],
    ['ownerB', '+919700000303', B.host, '/api/v1/admin/auth'],
  ] as const) {
    const r = (await otpLogin(app, host, phone, base)).res.body.data;
    tok[who] = r.accessToken;
    uid[who] = r.profile.id ?? r.profile.userId;
  }
  // Platform admin (email OTP + TOTP enrolment).
  const role = await db().platformRole.create({ data: { code: 'SUPER_ADMIN', name: 'Super Admin', permissions: ['*'] } });
  await db().platformRole.create({ data: { code: 'SUPPORT', name: 'Support', permissions: ['tenants:read'] } });
  await db().platformAdmin.create({ data: { email: 'root@platform.test', name: 'Root', roleId: role.id } });
  const t0 = Date.now();
  const r1 = await request(app).post('/api/v1/platform/auth/otp/request').set('Host', PH).send({ email: 'root@platform.test' }).expect(202);
  const code = await waitForCode('root@platform.test', t0);
  const v = await request(app).post('/api/v1/platform/auth/otp/verify').set('Host', PH).send({ email: 'root@platform.test', requestId: r1.body.data.requestId, code }).expect(200);
  tok.root = (await request(app).post('/api/v1/platform/auth/mfa').set('Host', PH).send({ mfaToken: v.body.data.mfaToken, code: totpNow(v.body.data.secret) }).expect(200)).body.data.accessToken;
});

afterAll(async () => {
  setDnsLookup(null);
  setCertProbe(null);
  await stopWorkers();
  await closeMessagingQueues();
  await rz.stop();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('memberships', () => {
  let planId: string;
  it('buys a membership with the wallet; idempotent by key', async () => {
    planId = (await db().membershipPlan.create({ data: { tenantId: A.tenantId, name: 'Gold', price: '500.00', durationDays: 30, discountPercent: '10.00', includedHours: '2.00', benefits: [] } })).id;
    await creditWallet(uid.c1!, '1000.00');
    const k = key();
    const r = await me('c1', 'post', '/memberships', { planId, method: 'WALLET' }, { 'Idempotency-Key': k }).expect(200);
    expect(r.body.data.status).toBe('ACTIVE');
    await me('c1', 'post', '/memberships', { planId, method: 'WALLET' }, { 'Idempotency-Key': k });
    expect((await db().user.findUniqueOrThrow({ where: { id: uid.c1 } })).walletBalance.toFixed(2)).toBe('500.00');
    expect(JSON.stringify((await me('c1', 'get', '/memberships').expect(200)).body.data)).toContain('Gold');
    const m = await db().userMembership.findFirstOrThrow({ where: { userId: uid.c1 } });
    expect(Number(m.hoursRemaining)).toBe(2);
  });

  it('quotes included hours and the member discount; the booking takes the hours, cancelling returns them', async () => {
    const q = (await me('c1', 'post', '/bookings/quote', { ...slot(0, day(2), 600, 180), useMembershipHours: true }).expect(200)).body.data;
    expect(q.membership).toMatchObject({ minutesCovered: 120, discountPercent: '10.00' });
    const plain = (await me('c1', 'post', '/bookings/quote', slot(0, day(2), 600, 180)).expect(200)).body.data;
    expect(Number(q.total)).toBeLessThan(Number(plain.total));
    const b = (await me('c1', 'post', '/bookings', { ...slot(0, day(2), 600, 180), useMembershipHours: true }).expect(201)).body.data;
    const row = await db().booking.findUniqueOrThrow({ where: { id: b.id } });
    expect(row.membershipMinutesUsed).toBe(120);
    expect(Number((await db().userMembership.findFirstOrThrow({ where: { userId: uid.c1 } })).hoursRemaining)).toBe(0);
    await me('c1', 'post', `/bookings/${b.id}/cancel`, { reason: 'changed plans' }).expect(200);
    expect(Number((await db().userMembership.findFirstOrThrow({ where: { userId: uid.c1 } })).hoursRemaining)).toBe(2);
  });

  it('reminds before expiry once, and expires it after the end', async () => {
    const m = await db().userMembership.findFirstOrThrow({ where: { userId: uid.c1 } });
    await db().userMembership.update({ where: { id: m.id }, data: { endsAt: new Date(Date.now() + 2 * 86_400_000) } });
    const t0 = Date.now();
    await runBookingMaintenance();
    await runBookingMaintenance();
    await waitFor(async () => (await outboxFor('+919811100001', t0)).some((x) => /membership ends/.test(x.text)));
    expect(await db().notification.count({ where: { userId: uid.c1, templateKey: 'membership_expiry' } })).toBe(1);
    await db().userMembership.update({ where: { id: m.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    await runBookingMaintenance();
    expect((await db().userMembership.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('EXPIRED');
  });

  it('counter sale needs the permission and (for cash) an open shift', async () => {
    await admin('staff', 'post', `/customers/${uid.c2}/memberships`, { planId, method: 'CASH' }).expect(409);
    await admin('staff', 'post', '/shifts', { branchId: A.branchId, openingCash: '0.00' }).expect(201);
    await admin('staff', 'post', `/customers/${uid.c2}/memberships`, { planId, method: 'CASH' }).expect(201);
    expect(await db().userMembership.count({ where: { userId: uid.c2, status: 'ACTIVE' } })).toBe(1);
  });

  it('is gated by the plan feature, and tokens do not cross cafes', async () => {
    await call(B.host, tok.c1, 'get', '/api/v1/me/memberships').expect(401);
    await call(B.host, tok.ownerB, 'get', '/api/v1/admin/memberships').expect(403);
  });
});

describe('tournaments', () => {
  let tid: string;
  it('wallet entry, capacity → waitlist, cancel refunds and tells the waitlist', async () => {
    tid = (await db().tournament.create({ data: { tenantId: A.tenantId, title: 'FIFA Cup', slug: 'fifa-cup', entryFee: '100.00', prizeInfo: {}, maxSlots: 2, registrationClosesAt: new Date(Date.now() + 3 * 86_400_000), startsAt: new Date(Date.now() + 4 * 86_400_000), status: 'PUBLISHED' } })).id;
    for (const c of ['c2', 'c3']) await creditWallet(uid[c]!, '300.00');
    const r1 = await me('c1', 'post', `/tournaments/${tid}/register`, { gamerTag: 'ace', method: 'WALLET' }, { 'Idempotency-Key': key() });
    if (r1.status !== 201) throw new Error(JSON.stringify(r1.body));
    const r2 = await me('c2', 'post', `/tournaments/${tid}/register`, { gamerTag: 'bolt', method: 'WALLET' }, { 'Idempotency-Key': key() }).expect(201);
    expect([r1.body.data.status, r2.body.data.status]).toEqual(['CONFIRMED', 'CONFIRMED']);
    await me('c1', 'post', `/tournaments/${tid}/register`, { gamerTag: 'ace', method: 'WALLET' }, { 'Idempotency-Key': key() }).expect(409);
    const r3 = await me('c3', 'post', `/tournaments/${tid}/register`, { gamerTag: 'comet', method: 'WALLET' }, { 'Idempotency-Key': key() }).expect(201);
    expect(r3.body.data.status).toBe('WAITLISTED');
    expect((await db().tournament.findUniqueOrThrow({ where: { id: tid } })).registeredCount).toBe(2);

    const before = Number((await db().user.findUniqueOrThrow({ where: { id: uid.c2 } })).walletBalance);
    const t0 = Date.now();
    await me('c2', 'post', `/tournament-registrations/${r2.body.data.registrationId}/cancel`, {}).expect(200);
    expect(Number((await db().user.findUniqueOrThrow({ where: { id: uid.c2 } })).walletBalance)).toBe(before + 100);
    expect((await db().tournament.findUniqueOrThrow({ where: { id: tid } })).registeredCount).toBe(1);
    await waitFor(async () => (await outboxFor('+919811100003', t0)).some((x) => /slot just opened/.test(x.text)));
  });

  it('staff export registrations as CSV', async () => {
    const r = await admin('owner', 'get', `/tournaments/${tid}/registrations?format=csv`).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.text).toContain('ace');
  });
});

describe('referrals', () => {
  it('links a new customer and rewards both once after their first paid, completed visit', async () => {
    const code = (await me('c1', 'get', '/referral').expect(200)).body.data.code as string;
    await me('c4', 'post', '/referral', { code: 'NOPE1234' }).expect(422);
    await me('c4', 'post', '/referral', { code }).expect(200);
    await me('c4', 'post', '/referral', { code }).expect(409);
    const b = (await me('c4', 'post', '/bookings', slot(1, day(3), 600)).expect(201)).body.data;
    // Paid at the counter, then played (a real cash payment row keeps the booking's paid total consistent).
    await db().payment.create({ data: { tenantId: A.tenantId, purpose: 'BOOKING', method: 'CASH', provider: 'MANUAL', status: 'CAPTURED', bookingId: b.id, userId: uid.c4!, amount: '150.00', capturedAt: new Date() } });
    await db().booking.update({ where: { id: b.id }, data: { status: 'COMPLETED', amountPaid: '150.00' } });
    const p1 = (await db().user.findUniqueOrThrow({ where: { id: uid.c1 } })).loyaltyPoints;
    expect(await asA(() => maybeRewardReferral(b.id))).toBe(true);
    expect(await asA(() => maybeRewardReferral(b.id))).toBe(false);
    expect((await db().user.findUniqueOrThrow({ where: { id: uid.c1 } })).loyaltyPoints).toBe(p1 + 100);
    expect((await db().user.findUniqueOrThrow({ where: { id: uid.c4 } })).loyaltyPoints).toBeGreaterThanOrEqual(50);
  });
});

describe('waitlist', () => {
  it('joins for a taken slot and is told when it frees up', async () => {
    const taken = (await me('c2', 'post', '/bookings', slot(2, day(5), 720)).expect(201)).body.data;
    const w = (await me('c3', 'post', '/waitlist', { stationId: A.stationIds[2], date: day(5), startMinute: 720, durationMinutes: 60 }).expect(201)).body.data;
    expect(w.status).toBe('WAITING');
    await runBookingMaintenance();
    expect((await db().waitlist.findUniqueOrThrow({ where: { id: w.id } })).status).toBe('WAITING');
    await me('c2', 'post', `/bookings/${taken.id}/cancel`, { reason: 'busy' }).expect(200);
    const t0 = Date.now();
    await runBookingMaintenance();
    expect((await db().waitlist.findUniqueOrThrow({ where: { id: w.id } })).status).toBe('NOTIFIED');
    const msg = await waitFor(async () => (await outboxFor('+919811100003', t0)).find((x) => /free on/.test(x.text)));
    expect(msg.text).toContain('/book?date=');
  });
});

describe('marketing', () => {
  it('templates: staff create a marketing template; the OTP template cannot be edited', async () => {
    await admin('staff', 'get', '/message-templates').expect(403);
    await admin('owner', 'post', '/message-templates', { key: 'weekend_offer', category: 'MARKETING', body: 'Weekend special: {{1}} off all PCs!' }).expect(201);
    await admin('owner', 'post', '/message-templates', { key: 'weekend_offer', category: 'MARKETING', body: 'dup body here' }).expect(409);
    const otp = await db().notificationTemplate.findFirstOrThrow({ where: { tenantId: A.tenantId, key: 'otp' } });
    await admin('owner', 'put', `/message-templates/${otp.id}`, { body: 'hacked {{1}}' }).expect(403);
  });

  it('campaigns reach only consenting customers; a STOP reply before delivery is honoured', async () => {
    await db().user.updateMany({ where: { id: { in: [uid.c1!, uid.c2!] } }, data: { marketingConsent: true, whatsappOptIn: true } });
    const aud = await admin('owner', 'post', '/campaigns/audience', { segment: 'ALL_CONSENTED' }).expect(200);
    expect(aud.body.data.recipients).toBe(2);
    await admin('owner', 'post', '/campaigns', { name: 'Utility misuse', templateKey: 'booking_confirmed', segment: 'ALL_CONSENTED' }).expect(422);
    const c = (await admin('owner', 'post', '/campaigns', { name: 'Weekend', templateKey: 'weekend_offer', params: ['20%'], segment: 'ALL_CONSENTED' }).expect(201)).body.data;
    // c2 withdraws consent after the campaign is queued but before delivery.
    await db().user.update({ where: { id: uid.c2 }, data: { marketingConsent: false } });
    const t0 = Date.now();
    expect((await admin('owner', 'post', `/campaigns/${c.id}/send`).expect(200)).body.data.recipients).toBe(1);
    await admin('owner', 'post', `/campaigns/${c.id}/send`).expect(409);
    await waitFor(async () => (await outboxFor('+919811100001', t0)).some((x) => /Weekend special/.test(x.text)));
    expect((await outboxFor('+919811100002', t0)).some((x) => /Weekend special/.test(x.text))).toBe(false);
    const stats = (await admin('owner', 'get', `/campaigns/${c.id}`).expect(200)).body.data;
    expect(stats.status).toBe('SENT');
  });

  it('a queued promotion is skipped if consent is withdrawn before the worker sends it', async () => {
    const n = await db().notification.create({ data: { tenantId: A.tenantId, userId: uid.c2!, channel: 'WHATSAPP', templateKey: 'weekend_offer', title: 'Promo', body: '', data: { params: ['10%'] }, status: 'QUEUED' } as never });
    const { enqueueNotification } = await import('../../src/modules/messaging/notify.js');
    await asA(() => enqueueNotification(n.id));
    await waitFor(async () => (await db().notification.findUniqueOrThrow({ where: { id: n.id } })).status === 'SKIPPED');
  });

  it('consent is also enforced for a default marketing template the cafe does not have yet', async () => {
    const tpl = await db().notificationTemplate.findFirstOrThrow({ where: { tenantId: A.tenantId, key: 'birthday_offer' } });
    await db().notificationTemplate.delete({ where: { id: tpl.id } });
    try {
      const n = await db().notification.create({ data: { tenantId: A.tenantId, userId: uid.c2!, channel: 'WHATSAPP', templateKey: 'birthday_offer', title: 'Birthday', body: '', data: { params: ['A', '10', 'X', 'Y'] }, status: 'QUEUED' } as never });
      const { enqueueNotification } = await import('../../src/modules/messaging/notify.js');
      await asA(() => enqueueNotification(n.id));
      await waitFor(async () => (await db().notification.findUniqueOrThrow({ where: { id: n.id } })).status === 'SKIPPED');
    } finally {
      const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = tpl;
      await db().notificationTemplate.create({ data: { ...rest, variables: rest.variables as object } });
    }
  });

  it('scheduled campaigns go out from the sweep; birthday offers once a year with a personal coupon', async () => {
    const c = (await admin('owner', 'post', '/campaigns', { name: 'Later', templateKey: 'weekend_offer', params: ['5%'], segment: 'ALL_CONSENTED', scheduledAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(201)).body.data;
    expect(c.status).toBe('SCHEDULED');
    await db().campaign.update({ where: { id: c.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
    const now = new Date();
    const dob = new Date(Date.UTC(1999, Number(localIsoDate(now, TZ).slice(5, 7)) - 1, Number(localIsoDate(now, TZ).slice(8, 10))));
    await db().user.update({ where: { id: uid.c1 }, data: { dateOfBirth: dob, name: 'Asha' } });
    resetBirthdayThrottle();
    const r = await runBookingMaintenance();
    expect(r.campaigns).toBe(1);
    expect(r.birthdayOffers).toBe(1);
    resetBirthdayThrottle();
    expect((await runBookingMaintenance()).birthdayOffers).toBe(0);
    const coupon = await db().coupon.findFirstOrThrow({ where: { tenantId: A.tenantId, userId: uid.c1 } });
    expect(coupon.code).toMatch(/^BDAY/);
    const offers = (await me('c1', 'get', '/offers').expect(200)).body.data;
    expect(JSON.stringify(offers)).toContain(coupon.code);
    // Someone else's personal coupon does not apply.
    const q = (await me('c2', 'post', '/bookings/quote', { ...slot(0, day(6), 600), couponCode: coupon.code }).expect(200)).body.data;
    expect(q.coupon.status).toBe('INVALID');
  });

  it('campaigns are a plan feature, and that gate does not leak onto other admin routes', async () => {
    await call(B.host, tok.ownerB, 'get', '/api/v1/admin/campaigns').expect(403);
    // Regression: a router-level guard once blocked every route mounted after the campaigns router.
    await call(B.host, tok.ownerB, 'get', '/api/v1/admin/domains').expect(200);
    await call(B.host, tok.ownerB, 'get', '/api/v1/admin/billing').expect(200);
  });
});

describe('WhatsApp webhook', () => {
  const appSecret = 'meta_app_secret_0123456789';
  const sign = (body: string) => `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
  const post = (payload: object, sig?: string) => {
    const body = JSON.stringify(payload);
    return request(app).post('/api/v1/webhooks/whatsapp').set('Host', A.host).set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig ?? sign(body)).send(body);
  };
  let logId: string;
  let notifId: string;

  beforeAll(async () => {
    await admin('owner', 'put', '/integrations/whatsapp', { phoneNumberId: '1234567890', businessAccountId: '9876543210', accessToken: 'EAAG-test-token-0123456789', appSecret, webhookVerifyToken: 'verify-me-please' }).expect(200);
    // Deliveries in this suite stay on the dev outbox: remove the token again but keep the webhook secrets.
    await db().tenantIntegration.updateMany({ where: { tenantId: A.tenantId, provider: 'WHATSAPP_CLOUD' }, data: { status: 'DISABLED' } });
    const n = await db().notification.create({ data: { tenantId: A.tenantId, userId: uid.c1!, channel: 'WHATSAPP', templateKey: 'booking_confirmed', title: 'x', body: '', status: 'SENT' } as never });
    notifId = n.id;
    logId = (await db().notificationLog.create({ data: { tenantId: A.tenantId, notificationId: n.id, channel: 'WHATSAPP', recipient: '+919811100001', templateKey: 'booking_confirmed', providerMessageId: 'wamid.TEST1', status: 'SENT', attempt: 1 } })).id;
  });

  it('answers the Meta verification challenge only with the right token', async () => {
    await request(app).get('/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42').set('Host', A.host).expect(403);
    const r = await request(app).get('/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=42').set('Host', A.host).expect(200);
    expect(r.text).toBe('42');
  });

  it('rejects bad signatures; statuses only move forward', async () => {
    const st = (status: string) => ({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.TEST1', status }] } }] }] });
    await post(st('read'), 'sha256=00').expect(401);
    await post(st('read')).expect(200);
    await post(st('delivered')).expect(200);
    expect((await db().notificationLog.findUniqueOrThrow({ where: { id: logId } })).status).toBe('READ');
    expect((await db().notification.findUniqueOrThrow({ where: { id: notifId } })).status).toBe('READ');
  });

  it('STOP withdraws marketing consent', async () => {
    await db().user.update({ where: { id: uid.c1 }, data: { marketingConsent: true } });
    await post({ entry: [{ changes: [{ value: { messages: [{ from: '919811100001', type: 'text', text: { body: 'STOP' } }] } }] }] }).expect(200);
    expect((await db().user.findUniqueOrThrow({ where: { id: uid.c1 } })).marketingConsent).toBe(false);
  });
});

describe('food-ready notice and CRM', () => {
  it('tells the customer when their order is ready', async () => {
    const cat = await db().menuCategory.create({ data: { tenantId: A.tenantId, name: 'Drinks', slug: 'drinks' } });
    const item = await db().menuItem.create({ data: { tenantId: A.tenantId, categoryId: cat.id, name: 'Lime soda', price: '40.00', taxRatePercent: '5.00' } });
    const sale = await admin('staff', 'post', '/pos/sale', { branchId: A.branchId, customer: { userId: uid.c4 }, food: [{ menuItemId: item.id, quantity: 1 }], payments: [{ method: 'CASH', amount: '40.00' }] }, { 'Idempotency-Key': key() });
    if (sale.status !== 201) throw new Error(JSON.stringify(sale.body));
    const order = sale.body.data;
    const orderId = (order.orderId ?? order.order?.id ?? (await db().order.findFirstOrThrow({ where: { tenantId: A.tenantId, userId: uid.c4 }, orderBy: { createdAt: 'desc' } })).id) as string;
    const t0 = Date.now();
    for (const action of ['CONFIRM', 'START', 'READY']) {
      const r = await admin('staff', 'post', `/orders/${orderId}/action`, { action });
      if (r.status !== 200 && action !== 'CONFIRM') throw new Error(`${action}: ${JSON.stringify(r.body)}`);
    }
    await waitFor(async () => (await outboxFor('+919811100004', t0)).some((x) => /is ready at the counter/.test(x.text)));
  });

  it('filters customers by segment and exports CSV (with permission)', async () => {
    await db().user.update({ where: { id: uid.c3 }, data: { marketingConsent: true, whatsappOptIn: true } });
    const consented = (await admin('owner', 'get', '/customers?segment=consented').expect(200)).body.data as Array<{ id: string; marketingConsent: boolean }>;
    expect(consented.map((c) => c.id)).toContain(uid.c3);
    expect(consented.every((c) => c.marketingConsent)).toBe(true);
    const members = (await admin('owner', 'get', '/customers?segment=members').expect(200)).body.data as Array<{ id: string }>;
    expect(members.map((m) => m.id)).toContain(uid.c2);
    const bday = (await admin('owner', 'get', '/customers?segment=birthday_month').expect(200)).body.data as Array<{ id: string }>;
    expect(bday.map((m) => m.id)).toEqual([uid.c1]);
    const csv = await admin('owner', 'get', '/customers?segment=all&format=csv').expect(200);
    expect(csv.text.split('\r\n')[0]).toContain('Marketing consent');
    await admin('staff', 'get', '/customers?format=csv').expect(403);
  });
});

describe('advanced reports', () => {
  it('returns KPIs with a comparison and exports CSV, Excel and PDF', async () => {
    const from = day(-7);
    const to = day(0);
    const r = (await admin('owner', 'get', `/reports/analytics?from=${from}&to=${to}&compare=previous&groupBy=day`).expect(200)).body.data;
    expect(r.kpis).toHaveProperty('revenue');
    expect(r.kpis.membershipRevenue).toBe('1000.00'); // wallet purchase + counter sale, 500 each
    expect(r.series).toHaveLength(8);
    expect(r.compare.from).toBe(day(-15));
    const csv = await admin('owner', 'get', `/reports/analytics?from=${from}&to=${to}&format=csv`).expect(200);
    expect(csv.text).toContain('Net revenue');
    const xlsx = await admin('owner', 'get', `/reports/analytics?from=${from}&to=${to}&format=xlsx`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const pdf = await admin('owner', 'get', `/reports/analytics?from=${from}&to=${to}&format=pdf`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('enforces the feature, permissions and range', async () => {
    await admin('staff', 'get', `/reports/analytics?from=${day(-1)}&to=${day(0)}`).expect(403);
    await admin('owner', 'get', `/reports/analytics?from=${day(-400)}&to=${day(0)}`).expect(422);
    await call(B.host, tok.ownerB, 'get', `/api/v1/admin/reports/analytics?from=${day(-1)}&to=${day(0)}`).expect(403);
  });
});

describe('custom domains', () => {
  const dns: Record<string, { txt?: string[]; cname?: string[]; a?: string[] }> = {};
  let domainId: string;
  beforeAll(() => {
    setDnsLookup({ txt: async (n) => dns[n]?.txt ?? [], cname: async (n) => dns[n]?.cname ?? [], a: async (n) => dns[n]?.a ?? [] });
    setCertProbe(async () => ({ validTo: new Date(Date.now() + 5 * 86_400_000) }));
  });

  it('adds a domain; it does not resolve until the TXT record proves ownership', async () => {
    await admin('owner', 'post', '/domains', { hostname: `evil.${PLATFORM}` }).expect(422);
    const d = (await admin('owner', 'post', '/domains', { hostname: 'play.growcafe.in' }).expect(201)).body.data;
    domainId = d.id;
    expect(d.dns.txt.name).toBe('_gcs-verify.play.growcafe.in');
    await call(B.host, tok.ownerB, 'post', '/api/v1/admin/domains', { hostname: 'play.growcafe.in' }).expect(403); // feature
    await request(app).get('/api/v1/public/bootstrap').set('Host', 'play.growcafe.in').expect(404);
    const failRes = await admin('owner', 'post', `/domains/${domainId}/verify`);
    if (failRes.status !== 200) throw new Error(JSON.stringify(failRes.body));
    const fail = failRes.body.data;
    expect(fail.status).toBe('FAILED');
    dns['_gcs-verify.play.growcafe.in'] = { txt: [d.dns.txt.value] };
    dns['play.growcafe.in'] = { cname: [`${d.dns.cname.value}.`] };
    const ok = (await admin('owner', 'post', `/domains/${domainId}/verify`).expect(200)).body.data;
    expect(ok).toMatchObject({ status: 'VERIFIED', check: { ownership: true, routing: true } });
    const site = await request(app).get('/api/v1/public/bootstrap').set('Host', 'play.growcafe.in').expect(200);
    expect(JSON.stringify(site.body)).toContain('Cafe grow');
    await call(B.host, tok.ownerB, 'post', `/api/v1/admin/domains/${domainId}/primary`).expect(403);
    await admin('owner', 'post', `/domains/${domainId}/primary`).expect(200);
  });

  it('the TLS edge may only get certificates for verified domains', async () => {
    await request(app).get('/api/internal/tls-ask?domain=play.growcafe.in').expect(200);
    await request(app).get('/api/internal/tls-ask?domain=random.example.com').expect(404);
    await request(app).get('/api/internal/tls-ask?domain=play.growcafe.in').set('X-Forwarded-For', '203.0.113.9').expect(403);
  });

  it('re-checks: expiring certificates are flagged; a removed TXT record disables the domain', async () => {
    await db().tenantDomain.update({ where: { id: domainId }, data: { lastCheckedAt: null } });
    resetBirthdayThrottle();
    await runBookingMaintenance();
    expect((await db().tenantDomain.findUniqueOrThrow({ where: { id: domainId } })).sslStatus).toBe('EXPIRING');
    delete dns['_gcs-verify.play.growcafe.in'];
    await db().tenantDomain.update({ where: { id: domainId }, data: { lastCheckedAt: null } });
    resetBirthdayThrottle();
    await runBookingMaintenance();
    const d = await db().tenantDomain.findUniqueOrThrow({ where: { id: domainId } });
    expect(d).toMatchObject({ status: 'FAILED', isPrimary: false });
    expect((await db().tenantDomain.findFirstOrThrow({ where: { tenantId: A.tenantId, type: 'SUBDOMAIN' } })).isPrimary).toBe(true);
    await request(app).get('/api/v1/public/bootstrap').set('Host', 'play.growcafe.in').expect(404);
  });
});

describe('SaaS billing', () => {
  let subId: string;
  const hook = (event: string, entity: { subscription?: object; payment?: object }, eventId?: string, secret = 'platform_webhook_secret_123') => {
    const w = rz.webhook(event, entity, eventId, secret);
    return request(app).post('/api/v1/webhooks/platform-razorpay').set(w.headers).send(w.body);
  };

  it('shows plans and refuses a downgrade the cafe does not fit', async () => {
    const r = (await admin('owner', 'get', '/billing').expect(200)).body.data;
    expect(r.configured).toBe(true);
    expect(r.plans.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['PRO', 'MINI']));
    await admin('staff', 'get', '/billing').expect(403);
    await admin('owner', 'post', '/billing/checkout', { planCode: 'MINI', cycle: 'MONTHLY' }).expect(402);
  });

  it('checkout → signed webhooks activate the plan; duplicates are no-ops', async () => {
    const r = (await admin('owner', 'post', '/billing/checkout', { planCode: 'PRO', cycle: 'MONTHLY' }).expect(201)).body.data;
    subId = r.subscriptionId;
    expect(r.checkoutUrl).toMatch(/^https:\/\/rzp\.io/);
    const charge = rz.chargeSubscription(subId, 299_900);
    const ok = await hook('subscription.charged', { subscription: charge.subscription, payment: charge.payment }, 'evt_bill_1').expect(200);
    expect(ok.body.data.outcome).toBe('active');
    expect((await hook('subscription.charged', { subscription: charge.subscription, payment: charge.payment }, 'evt_bill_1').expect(200)).body.data.duplicate).toBe(true);
    await hook('subscription.charged', { subscription: charge.subscription }, 'evt_bad', 'wrong-secret').expect(400);
    const sub = await db().tenantSubscription.findUniqueOrThrow({ where: { razorpaySubscriptionId: subId } });
    expect(sub.status).toBe('ACTIVE');
    expect(await db().subscriptionPayment.count({ where: { subscriptionId: sub.id, status: 'PAID' } })).toBe(1);
    expect(await db().tenantSubscription.count({ where: { tenantId: A.tenantId } })).toBe(1); // the trial row became the paid subscription
  });

  it('a failed renewal gives a grace period, then suspends; the owner can still sign in and pay', async () => {
    const failed = rz.chargeSubscription(subId, 299_900, 'failed');
    await hook('subscription.pending', { subscription: failed.subscription, payment: failed.payment }, 'evt_bill_2').expect(200);
    const sub = await db().tenantSubscription.findUniqueOrThrow({ where: { razorpaySubscriptionId: subId } });
    expect(sub.status).toBe('PAST_DUE');
    expect(sub.graceEndsAt!.getTime()).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);
    expect((await runBookingMaintenance()).billingSuspended).toBe(0);
    await db().tenantSubscription.update({ where: { id: sub.id }, data: { graceEndsAt: new Date(Date.now() - 1000) } });
    expect((await runBookingMaintenance()).billingSuspended).toBe(1);
    const t = await db().tenant.findUniqueOrThrow({ where: { id: A.tenantId } });
    expect(t.status).toBe('SUSPENDED');
    expect(t.suspensionReason).toMatch(/^Billing:/);
    await me('c1', 'get', '/memberships').expect(403);
    await admin('owner', 'get', '/settings').expect(403);
    const billing = (await admin('owner', 'get', '/billing').expect(200)).body.data;
    expect(billing).toMatchObject({ locked: true, tenant: { suspendedForBilling: true } });
    // Paying again (Razorpay retries succeed) reactivates the cafe.
    const paid = rz.chargeSubscription(subId, 299_900);
    await hook('subscription.charged', { subscription: paid.subscription, payment: paid.payment }, 'evt_bill_3').expect(200);
    expect((await db().tenant.findUniqueOrThrow({ where: { id: A.tenantId } })).status).toBe('ACTIVE');
    await admin('owner', 'get', '/settings').expect(200);
  });

  it('an admin suspension (not billing) blocks the billing screens too', async () => {
    await db().tenant.update({ where: { id: B.tenantId }, data: { status: 'SUSPENDED', suspensionReason: 'Abuse report' } });
    await invalidateTenantCache(B.tenantId);
    await call(B.host, tok.ownerB, 'get', '/api/v1/admin/billing').expect(403);
    await db().tenant.update({ where: { id: B.tenantId }, data: { status: 'ACTIVE', suspensionReason: null } });
    await invalidateTenantCache(B.tenantId);
  });

  it('cancel at period end keeps service until then', async () => {
    const r = (await admin('owner', 'post', '/billing/cancel', { reason: 'testing' }).expect(200)).body.data;
    expect(r.cancelAtPeriodEnd).toBe(true);
    await admin('owner', 'post', '/billing/cancel', {}).expect(409);
    expect((await runBookingMaintenance()).billingSuspended).toBe(0);
  });
});

describe('support access (impersonation)', () => {
  let ticket: string;
  it('needs a reason; issues a single-use ticket bound to the cafe', async () => {
    await platform('post', `/tenants/${A.tenantId}/impersonate`, { reason: 'short' }).expect(422);
    const r = (await platform('post', `/tenants/${A.tenantId}/impersonate`, { reason: 'Owner asked for help with stations' }).expect(200)).body.data;
    ticket = r.ticket;
    expect(r.host).toBe(A.host);
    await request(app).post('/api/v1/admin/auth/impersonation/exchange').set('Host', B.host).send({ ticket }).expect(401); // wrong cafe burns it
    const again = (await platform('post', `/tenants/${A.tenantId}/impersonate`, { reason: 'Owner asked for help with stations' }).expect(200)).body.data;
    ticket = again.ticket;
  });

  it('gives a time-limited owner session with a banner; actions are attributed; billing is withheld', async () => {
    const s = (await request(app).post('/api/v1/admin/auth/impersonation/exchange').set('Host', A.host).send({ ticket }).expect(200)).body.data;
    await request(app).post('/api/v1/admin/auth/impersonation/exchange').set('Host', A.host).send({ ticket }).expect(401);
    expect(s.profile.impersonation).toMatchObject({ adminName: 'Root', reason: 'Owner asked for help with stations' });
    expect(Date.parse(s.profile.impersonation.expiresAt) - Date.now()).toBeLessThanOrEqual(60 * 60_000 + 5000);
    expect(s.profile.permissions).not.toContain('billing:manage');
    await call(A.host, s.accessToken, 'get', '/api/v1/admin/billing').expect(403);
    await call(A.host, s.accessToken, 'post', '/api/v1/admin/message-templates', { key: 'support_made', category: 'UTILITY', body: 'Made by support {{1}}' }).expect(201);
    const log = await db().auditLog.findFirstOrThrow({ where: { tenantId: A.tenantId, action: 'template.created', entityId: { not: null } }, orderBy: { createdAt: 'desc' } });
    expect(log.impersonatorId).toBeTruthy();
    expect(await db().platformAuditLog.count({ where: { action: 'tenant.impersonation_started', impersonation: true } })).toBe(2);
    const live = (await platform('get', '/impersonations').expect(200)).body.data;
    expect(live).toHaveLength(1);
    await platform('post', `/impersonations/${live[0].id}/end`).expect(200);
    await call(A.host, s.accessToken, 'get', '/api/v1/admin/customers').expect(401);
  });
});

describe('platform analytics and admins', () => {
  it('MRR/ARR from active subscriptions; GMV and subscription revenue from real rows', async () => {
    const r = (await platform('get', '/analytics').expect(200)).body.data;
    expect(r.mrr).toBe('2999.00');
    expect(r.arr).toBe('35988.00');
    expect(r.tenants.ACTIVE).toBeGreaterThanOrEqual(2);
    expect(r.subscriptionRevenueThisMonth).toBe('5998.00');
    expect(r.series).toHaveLength(12);
    const pays = (await platform('get', '/billing/payments?status=FAILED').expect(200)).body;
    expect(pays.meta.total).toBe(1);
  });

  it('manages admins and keeps at least one Super Admin', async () => {
    const roles = (await platform('get', '/admins').expect(200)).body.data.roles as Array<{ id: string; code: string }>;
    const support = roles.find((x) => x.code === 'SUPPORT')!;
    const created = (await platform('post', '/admins', { email: 'help@platform.test', name: 'Helper', roleId: support.id }).expect(201)).body.data;
    await platform('post', '/admins', { email: 'help@platform.test', name: 'Helper', roleId: support.id }).expect(409);
    const rootId = (await db().platformAdmin.findUniqueOrThrow({ where: { email: 'root@platform.test' } })).id;
    await platform('patch', `/admins/${rootId}`, { isActive: false }).expect(409);
    await platform('patch', `/admins/${created.id}`, { isActive: false }).expect(200);
    expect((await db().platformAdmin.findUniqueOrThrow({ where: { id: created.id } })).isActive).toBe(false);
  });
});

describe('payment & ledger integrity after every flow in this file (Phase 8 audit)', () => {
  it('no money or ledger mismatches in any cafe', async () => {
    const { runIntegrityAudit } = await import('../../src/modules/audit/integrity.js');
    const report = await runIntegrityAudit();
    const errors = report.byTenant.flatMap((t) => t.findings.filter((f) => f.severity === 'error').map((f) => `${t.slug} ${f.check} ${f.detail}`));
    expect(errors).toEqual([]);
  });
});

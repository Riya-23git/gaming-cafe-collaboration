import { Router } from 'express';
import { membershipPurchaseSchema, referralCodeSchema, tournamentRegisterSchema, waitlistJoinSchema } from '@gcs/validation';
import { z } from 'zod';
import { idempotencyKeyOf, idempotent } from '../../http/middleware/idempotency.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireFeature } from '../../tenancy/plan.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { plain } from '../admin/crud.js';
import { currentCustomer } from '../auth/middleware.js';
import { myMemberships, purchaseMembership } from './memberships.js';
import { applyReferralCode, referralSummary } from './referrals.js';
import { cancelRegistration, payRegistration, registerForTournament } from './tournaments.js';
import { joinWaitlist, leaveWaitlist } from './waitlist.js';

/** Customer account (/api/v1/me): memberships, tournaments, referral, waitlist, invoices, offers, notifications. */
export const growthCustomerRouter: Router = Router();
const db = () => tenantDb();
const me = () => currentCustomer().userId;
const id = (v: unknown) => z.string().regex(/^c[a-z0-9]{20,29}$/).parse(v);
const byCustomer = () => `c:${currentCustomer().userId}`;

// ---------------------------------------------------------------- memberships
growthCustomerRouter.get('/memberships', requireFeature('memberships'), async (_req, res) => {
  const plans = await db().membershipPlan.findMany({ where: { isActive: true, showOnSite: true }, orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }], omit: { passKey: true } });
  sendOk(res, { plans: plain(plans), mine: await myMemberships(me()) });
});

growthCustomerRouter.post('/memberships', requireFeature('memberships'), rateLimit({ name: 'membership-buy', limit: 10, windowSeconds: 600, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const body = membershipPurchaseSchema.parse(req.body);
  const r = await idempotent(`membership:${me()}`, idempotencyKeyOf(req, true), body, async () => ({ status: 200, data: await purchaseMembership(me(), body.planId, body.method, body.passKey) }));
  sendOk(res, r.data);
});

// ---------------------------------------------------------------- tournaments
growthCustomerRouter.get('/tournaments', requireFeature('tournaments'), async (_req, res) => {
  const rows = await db().tournamentRegistration.findMany({
    where: { userId: me() },
    orderBy: { createdAt: 'desc' },
    include: { tournament: { select: { id: true, title: true, slug: true, startsAt: true, registrationClosesAt: true, entryFee: true, format: true, status: true, bannerUrl: true } }, team: { select: { name: true, members: true } } },
  });
  sendOk(res, plain(rows));
});

growthCustomerRouter.post('/tournaments/:id/register', requireFeature('tournaments'), rateLimit({ name: 'tournament-register', limit: 10, windowSeconds: 600, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const tid = id(req.params.id);
  const body = tournamentRegisterSchema.parse(req.body);
  const r = await idempotent(`tournament:${me()}:${tid}`, idempotencyKeyOf(req, true), body, async () => ({ status: 201, data: await registerForTournament(tid, me(), body) }));
  sendOk(res, r.data, undefined, r.status);
});

growthCustomerRouter.post('/tournament-registrations/:id/pay', requireFeature('tournaments'), async (req, res) => {
  const rid = id(req.params.id);
  const body = z.object({ method: z.enum(['ONLINE', 'WALLET']).default('ONLINE') }).parse(req.body);
  const r = await idempotent(`tournament-pay:${me()}:${rid}`, idempotencyKeyOf(req, true), body, async () => ({ status: 200, data: await payRegistration(rid, me(), body.method) }));
  sendOk(res, r.data);
});

growthCustomerRouter.post('/tournament-registrations/:id/cancel', requireFeature('tournaments'), async (req, res) => {
  sendOk(res, await cancelRegistration(id(req.params.id), { type: 'CUSTOMER', id: me() }, { userId: me() }));
});

// ---------------------------------------------------------------- referral
growthCustomerRouter.get('/referral', async (_req, res) => {
  sendOk(res, await referralSummary(me()));
});

growthCustomerRouter.post('/referral', rateLimit({ name: 'referral-apply', limit: 10, windowSeconds: 3600, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  const body = z.object({ code: referralCodeSchema }).parse(req.body);
  sendOk(res, await applyReferralCode(me(), body.code));
});

// ---------------------------------------------------------------- waitlist
growthCustomerRouter.get('/waitlist', async (_req, res) => {
  const rows = await db().waitlist.findMany({ where: { userId: me() }, orderBy: { desiredStartAt: 'desc' }, take: 30, include: { station: { select: { name: true } }, branch: { select: { name: true } } } });
  sendOk(res, plain(rows));
});

growthCustomerRouter.post('/waitlist', rateLimit({ name: 'waitlist', limit: 20, windowSeconds: 3600, onRedisError: 'closed', key: byCustomer }), async (req, res) => {
  sendOk(res, await joinWaitlist(me(), waitlistJoinSchema.parse(req.body)), undefined, 201);
});

growthCustomerRouter.delete('/waitlist/:id', async (req, res) => {
  sendOk(res, await leaveWaitlist(me(), id(req.params.id)));
});

// ---------------------------------------------------------------- invoices, offers, notifications
growthCustomerRouter.get('/invoices', async (_req, res) => {
  const rows = await db().taxInvoice.findMany({ where: { userId: me(), status: 'ISSUED' }, orderBy: { issuedAt: 'desc' }, take: 50, select: { invoiceNumber: true, issuedAt: true, total: true, accessToken: true, booking: { select: { bookingNumber: true } }, order: { select: { orderNumber: true } } } });
  sendOk(res, rows.map(({ accessToken, ...r }) => ({ ...(plain(r) as object), url: `/api/v1/public/invoices/${accessToken}.pdf` })));
});

/** Personal offers (e.g. birthday coupons) that this customer can still use. */
growthCustomerRouter.get('/offers', async (_req, res) => {
  const now = new Date();
  const rows = await db().coupon.findMany({
    where: { userId: me(), isActive: true, OR: [{ validTo: null }, { validTo: { gt: now } }] },
    orderBy: { createdAt: 'desc' },
    select: { id: true, code: true, description: true, type: true, value: true, maxDiscount: true, minOrderAmount: true, validTo: true, usageLimit: true, usedCount: true },
  });
  sendOk(res, plain(rows.filter((c) => c.usageLimit === null || c.usedCount < c.usageLimit)));
});

growthCustomerRouter.get('/notifications', async (_req, res) => {
  const rows = await db().notification.findMany({ where: { userId: me() }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, title: true, templateKey: true, status: true, createdAt: true, campaignId: true } });
  sendOk(res, plain(rows));
});


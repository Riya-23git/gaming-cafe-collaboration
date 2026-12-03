import { randomBytes } from 'node:crypto';
import { growthCustomerRouter } from '../growth/customer-routes.js';
import { attachReferrer } from '../growth/referrals.js';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { CustomerProfile } from '@gcs/types';
import { customerQuickLoginSchema, emailUpdateSchema,emailVerifySchema, otpRequestSchema, otpVerifySchema, profileUpdateSchema, indianMobile, reviewCreateSchema } from '@gcs/validation';
import { pepperedHash } from '../../lib/crypto.js';
import { assertCsrf, clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../../lib/cookies.js';
import { AppError } from '../../lib/errors.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireTenantHost } from '../../http/middleware/tenant.js';
import { requireContext, requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentCustomer, requireCustomer } from './middleware.js';
import { customerBookingRouter } from '../booking/customer-routes.js';
import { otpDeliveryStatus, requestOtp, verifyOtp } from './otp.service.js';
import { createTenantSession, revokeTenantSession, rotateTenantRefresh, type IssuedSession } from './session.service.js';

/** Customer authentication: WhatsApp OTP (email recovery), refresh rotation, profile. */
export const customerAuthRouter: Router = Router();
export const meRouter: Router = Router();

customerAuthRouter.use(requireTenantHost);
meRouter.use(requireTenantHost, requireCustomer);
meRouter.use(customerBookingRouter, growthCustomerRouter);

const verifyLimiter = rateLimit({ name: 'otp-verify', limit: 30, windowSeconds: 600, onRedisError: 'closed' });

function locale(req: { get(h: string): string | undefined }): string {
  const lang = req.get('accept-language') ?? '';
  return lang.startsWith('ta') && requireTenant().supportedLocales.includes('ta') ? 'ta' : requireTenant().defaultLocale;
}

function sendSession(res: Response, session: IssuedSession, profile: CustomerProfile) {
  setRefreshCookie(res, 'customer', session.refreshToken, session.refreshExpiresAt);
  sendOk(res, { mfa: 'none' as const, accessToken: session.accessToken, accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(), profile });
}

export async function loadCustomerProfile(userId: string): Promise<CustomerProfile> {
  const u = await tenantDb().user.findUniqueOrThrow({ where: { id: userId } });
  return {
    id: u.id,
    phone: u.phone,
    name: u.name,
    email: u.email,
    emailVerified: Boolean(u.emailVerifiedAt),
    locale: u.locale,
    loyaltyPoints: u.loyaltyPoints,
    walletBalance: u.walletBalance.toFixed(2),
    whatsappOptIn: u.whatsappOptIn,
    marketingConsent: u.marketingConsent,
    dateOfBirth: u.dateOfBirth ? u.dateOfBirth.toISOString().slice(0, 10) : null,
    referralCode: u.referralCode,
  };
}

async function uniqueReferralCode(): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase();
    if (code.length === 8 && !(await tenantDb().user.findFirst({ where: { referralCode: code }, select: { id: true } }))) return code;
  }
  throw new AppError('INTERNAL_ERROR', 'Could not allocate referral code');
}

customerAuthRouter.post('/otp/request', async (req, res) => {
  const body = otpRequestSchema.parse(req.body);
  const result = await requestOtp({ phone: body.phone, purpose: body.channel === 'EMAIL' ? 'RECOVERY' : 'LOGIN', channel: body.channel, ip: req.ip, locale: locale(req) });
  sendOk(res, result, undefined, 202);
});

customerAuthRouter.get('/otp/:id/status', async (req, res) => {
  const phone = indianMobile.parse(req.query.phone);
  sendOk(res, await otpDeliveryStatus(z.string().max(40).parse(req.params.id), phone));
});

customerAuthRouter.post('/otp/verify', verifyLimiter, async (req, res) => {
  const body = otpVerifySchema.parse(req.body);
  await verifyOtp({ requestId: body.requestId, phone: body.phone, code: body.code, purpose: ['LOGIN', 'RECOVERY'] });
  const db = tenantDb();
  const tenantId = requireTenantId();
  let user = await db.user.findFirst({ where: { phone: body.phone } });
  const isNew = !user;
  if (!user) {
    user = await db.user.create({ data: { tenantId, phone: body.phone, phoneVerifiedAt: new Date(), referralCode: await uniqueReferralCode(), locale: locale(req) } });
    await attachReferrer(user.id, body.referralCode);
  } else {
    if (user.status === 'BLOCKED') throw new AppError('FORBIDDEN', 'This account has been blocked. Please contact the cafe.');
    user = await db.user.update({ where: { id: user.id }, data: { phoneVerifiedAt: user.phoneVerifiedAt ?? new Date(), lastLoginAt: new Date(), lockedUntil: null, status: 'ACTIVE' } });
  }
  const session = await createTenantSession({ userId: user.id, kind: 'CUSTOMER' });
  requireContext().principal = { kind: 'customer', userId: user.id, tenantId, sessionId: session.sessionId };
  await audit({ action: isNew ? 'customer.registered' : 'customer.login', entityType: 'user', entityId: user.id });
  sendSession(res, session, await loadCustomerProfile(user.id));
});

const quickLoginLimiter = rateLimit({ name: 'quick-login', limit: 20, windowSeconds: 600, onRedisError: 'closed' });

/**
 * Sign in with name + mobile number only (no OTP; the cafe's choice). New number: creates the account with that
 * name. Existing number: signs in and fills the name only if the account had none (an existing name is kept).
 */
customerAuthRouter.post('/login', quickLoginLimiter, async (req, res) => {
  const body = customerQuickLoginSchema.parse(req.body);
  const db = tenantDb();
  const tenantId = requireTenantId();
  let user = await db.user.findFirst({ where: { phone: body.phone } });
  const isNew = !user;
  if (!user) {
    user = await db.user.create({ data: { tenantId, phone: body.phone, name: body.name, referralCode: await uniqueReferralCode(), locale: locale(req) } });
    await attachReferrer(user.id, body.referralCode);
  } else {
    if (user.status === 'BLOCKED') throw new AppError('FORBIDDEN', 'This account has been blocked. Please contact the cafe.');
    user = await db.user.update({ where: { id: user.id }, data: { ...(user.name ? {} : { name: body.name }), lastLoginAt: new Date(), lockedUntil: null, status: 'ACTIVE' } });
  }
  const session = await createTenantSession({ userId: user.id, kind: 'CUSTOMER' });
  requireContext().principal = { kind: 'customer', userId: user.id, tenantId, sessionId: session.sessionId };
  await audit({ action: isNew ? 'customer.registered' : 'customer.login', entityType: 'user', entityId: user.id, after: { method: 'name_phone' } });
  sendSession(res, session, await loadCustomerProfile(user.id));
});

customerAuthRouter.post('/refresh', async (req, res) => {
  assertCsrf(req);
  const raw = readRefreshCookie(req, 'customer');
  if (!raw) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  try {
    const session = await rotateTenantRefresh(raw, 'CUSTOMER');
    sendSession(res, session, await loadCustomerProfile(session.userId));
  } catch (err) {
    if (err instanceof AppError && err.code === 'UNAUTHENTICATED') clearRefreshCookie(res, 'customer');
    throw err;
  }
});

customerAuthRouter.post('/logout', async (req, res) => {
  assertCsrf(req);
  const raw = readRefreshCookie(req, 'customer');
  if (raw) {
    const token = await tenantDb().refreshToken.findFirst({ where: { tokenHash: pepperedHash(raw) }, select: { sessionId: true } });
    if (token) await revokeTenantSession(token.sessionId, 'logout');
  }
  clearRefreshCookie(res, 'customer');
  sendOk(res, { loggedOut: true });
});

// ---------------- /api/v1/me ----------------

meRouter.get('/', async (_req, res) => {
  sendOk(res, await loadCustomerProfile(currentCustomer().userId));
});

meRouter.patch('/', async (req, res) => {
  const body = profileUpdateSchema.parse(req.body);
  const { userId } = currentCustomer();
  const now = new Date();
  await tenantDb().user.update({
    where: { id: userId },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.locale !== undefined ? { locale: body.locale } : {}),
      ...(body.whatsappOptIn !== undefined ? { whatsappOptIn: body.whatsappOptIn, whatsappOptInAt: body.whatsappOptIn ? now : null } : {}),
      ...(body.marketingConsent !== undefined ? { marketingConsent: body.marketingConsent, marketingConsentAt: body.marketingConsent ? now : null } : {}),
      ...(body.dateOfBirth !== undefined ? { dateOfBirth: body.dateOfBirth ? new Date(`${body.dateOfBirth}T00:00:00Z`) : null } : {}),
    },
  });
  sendOk(res, await loadCustomerProfile(userId));
});

meRouter.get('/sessions', async (_req, res) => {
  const p = currentCustomer();
  const sessions = await tenantDb().userSession.findMany({
    where: { userId: p.userId, kind: 'CUSTOMER', revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true },
  });
  sendOk(res, sessions.map((s) => ({ ...s, current: s.id === p.sessionId })));
});

meRouter.delete('/sessions/:id', async (req, res) => {
  const p = currentCustomer();
  const target = await tenantDb().userSession.findFirst({ where: { id: z.string().max(40).parse(req.params.id), userId: p.userId } });
  if (!target) throw new AppError('NOT_FOUND', 'Session not found');
  await revokeTenantSession(target.id, 'user_revoked');
  sendOk(res, { revoked: true });
});

/** Add a recovery email: sends a code to the new address; verified on /email/verify. */
meRouter.post('/email', async (req, res) => {
  const { email } = emailUpdateSchema.parse(req.body);
  const user = await tenantDb().user.findUniqueOrThrow({ where: { id: currentCustomer().userId } });
  sendOk(res, await requestOtp({ phone: user.phone, purpose: 'EMAIL_VERIFY', channel: 'EMAIL', email, ip: req.ip, locale: user.locale }), undefined, 202);
});

meRouter.post('/email/verify', verifyLimiter, async (req, res) => {
  const body = emailVerifySchema.parse(req.body);
  const { userId } = currentCustomer();
  const user = await tenantDb().user.findUniqueOrThrow({ where: { id: userId } });
  const otp = await verifyOtp({ requestId: body.requestId, phone: user.phone, code: body.code, purpose: 'EMAIL_VERIFY' });
  if (!otp.destination) throw new AppError('OTP_INVALID', 'Invalid verification');
  await tenantDb().user.update({ where: { id: userId }, data: { email: otp.destination, emailVerifiedAt: new Date() } });
  await audit({ action: 'customer.email_verified', entityType: 'user', entityId: userId });
  sendOk(res, await loadCustomerProfile(userId));
});

/** Reviews come only from the customer's own COMPLETED bookings (one per booking) and start PENDING moderation. */
meRouter.get('/reviews/eligible', async (_req, res) => {
  const { userId } = currentCustomer();
  const rows = await tenantDb().booking.findMany({
    where: { userId, status: 'COMPLETED', review: { is: null } },
    orderBy: { startAt: 'desc' },
    take: 10,
    select: { id: true, bookingNumber: true, startAt: true, station: { select: { name: true } } },
  });
  sendOk(res, rows.map((b) => ({ ...b, startAt: b.startAt.toISOString() })));
});

meRouter.post('/reviews', async (req, res) => {
  const body = reviewCreateSchema.parse(req.body);
  const { userId } = currentCustomer();
  const db = tenantDb();
  const booking = await db.booking.findFirst({ where: { id: body.bookingId, userId } });
  if (!booking) throw new AppError('NOT_FOUND', 'Booking not found');
  if (booking.status !== 'COMPLETED') throw new AppError('CONFLICT', 'You can review a session after it is completed');
  const review = await db.review.create({ data: { tenantId: requireTenantId(), userId, bookingId: booking.id, rating: body.rating, comment: body.comment, status: 'PENDING' } });
  await audit({ action: 'review.submitted', entityType: 'review', entityId: review.id });
  sendOk(res, { id: review.id, status: review.status }, undefined, 201);
});

import { randomBytes } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';

import type { PlatformAdminProfile } from '@gcs/types';
import { mfaVerifySchema, platformOtpRequestSchema, platformOtpVerifySchema } from '@gcs/validation';
import { env } from '../../config/env.js';
import { assertCsrf, clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../../lib/cookies.js';
import { decryptScoped, encryptScoped, pepperedHash, randomToken, safeEqualHex, secureNumericCode, sha256Hex } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { signAccessToken, signMfaToken, verifyAccessToken, verifyMfaToken } from '../../lib/jwt.js';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../../lib/totp.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requirePlatformHost } from '../../http/middleware/tenant.js';
import { currentContext, requireContext } from '../../tenancy/context.js';
import { platformKey } from '../../tenancy/keys.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { enqueuePlatformEmail } from '../messaging/delivery.js';
import { platformAudit } from '../audit/audit.js';
import { bearerToken } from '../auth/middleware.js';

/**
 * Super Admin authentication: email OTP + MANDATORY TOTP (first login forces enrolment).
 * Only reachable on platform.{PLATFORM_DOMAIN}.
 */
const OTP_TTL_MS = 5 * 60_000;
const RESEND_MS = 30_000;
const REUSE_GRACE_MS = 15_000;

export const PLATFORM_PERMISSIONS = ['tenants:read', 'tenants:write', 'tenants:approve', 'tenants:suspend', 'plans:write', 'audit:read', 'tenants:impersonate', 'admins:manage'] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

const scopeFor = (adminId: string) => `platform-admin:${adminId}`;

/** Grants the SYSTEM platform path for unauthenticated auth endpoints. */
const platformSystem: RequestHandler = (_req, _res, next) => {
  requireContext().platformAccess = { actor: { type: 'SYSTEM', job: 'platform-auth' }, reason: 'platform authentication' };
  next();
};

function permissionsOf(raw: unknown): string[] {
  const list = Array.isArray(raw) ? (raw.filter((p) => typeof p === 'string') as string[]) : [];
  return list.includes('*') ? [...PLATFORM_PERMISSIONS] : list.filter((p) => (PLATFORM_PERMISSIONS as readonly string[]).includes(p));
}

async function profile(adminId: string): Promise<PlatformAdminProfile> {
  const a = await platformDb().platformAdmin.findUniqueOrThrow({ where: { id: adminId }, include: { role: true } });
  return { id: a.id, email: a.email, name: a.name, roleCode: a.role.code, permissions: permissionsOf(a.role.permissions) };
}

async function limit(key: string, max: number, windowSec: number, message: string) {
  let count: number;
  try {
    const r = (await redis().multi().incr(key).expire(key, windowSec, 'NX').exec()) as [[null, number], unknown];
    count = r[0][1];
  } catch {
    throw new AppError('SERVICE_UNAVAILABLE', 'Sign-in temporarily unavailable');
  }
  if (count > max) throw new AppError('RATE_LIMITED', message);
}

async function createSession(res: Response, adminId: string) {
  const db = platformDb();
  const ctx = currentContext();
  const expiresAt = new Date(Date.now() + env().PLATFORM_SESSION_HOURS * 3_600_000);
  const refresh = randomToken(32);
  const session = await db.platformSession.create({
    data: { adminId, ip: ctx?.ip ?? null, userAgent: ctx?.userAgent ?? null, mfaVerifiedAt: new Date(), expiresAt, refreshTokens: { create: { tokenHash: pepperedHash(refresh), expiresAt } } },
  });
  await db.platformAdmin.update({ where: { id: adminId }, data: { lastLoginAt: new Date() } });
  const access = await signAccessToken({ sub: adminId, sid: session.id, typ: 'platform' });
  setRefreshCookie(res, 'platform', refresh, expiresAt);
  return { mfa: 'none' as const, accessToken: access.token, accessTokenExpiresAt: access.expiresAt.toISOString(), profile: await profile(adminId) };
}

export const platformAuthRouter: Router = Router();
platformAuthRouter.use(requirePlatformHost, platformSystem);

platformAuthRouter.post('/otp/request', async (req, res) => {
  const { email } = platformOtpRequestSchema.parse(req.body);
  const db = platformDb();
  // Resend cooldown first: a request during the cooldown is refused without using up the hourly allowance.
  const latest = await db.platformOtpRequest.findFirst({ where: { email }, orderBy: { createdAt: 'desc' } });
  if (latest && Date.now() - latest.lastSentAt.getTime() < RESEND_MS) throw new AppError('RATE_LIMITED', 'Please wait before requesting another code.');
  await limit(platformKey('p-otp-email', sha256Hex(email).slice(0, 32)), 5, 3600, 'Too many codes requested. Try again later.');
  if (req.ip) await limit(platformKey('p-otp-ip', req.ip), 20, 3600, 'Too many requests from your network.');
  await db.platformOtpRequest.updateMany({ where: { email, consumedAt: null, expiresAt: { gt: new Date() } }, data: { expiresAt: new Date() } });
  const id = `potp${randomBytes(12).toString('hex')}`.slice(0, 28);
  const code = secureNumericCode(6);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  await db.platformOtpRequest.create({ data: { id, email, codeHash: pepperedHash(`${id}:${code}`), expiresAt, ip: req.ip ?? null } });
  const admin = await db.platformAdmin.findUnique({ where: { email } });
  if (admin?.isActive) {
    await enqueuePlatformEmail(email, 'Your platform sign-in code', `${code} is your sign-in code. It expires in 5 minutes.\nIf you did not try to sign in, secure your account.`);
  } else {
    logger.info({ email }, 'platform OTP requested for unknown/inactive admin (not sent)');
  }
  sendOk(res, { requestId: id, channel: 'EMAIL' as const, destinationHint: email.replace(/^(.{2}).*@/, '$1•••@'), expiresAt: expiresAt.toISOString(), resendAvailableAt: new Date(Date.now() + RESEND_MS).toISOString() }, undefined, 202);
});

platformAuthRouter.post('/otp/verify', rateLimit({ name: 'p-otp-verify', limit: 20, windowSeconds: 600, onRedisError: 'closed' }), async (req, res) => {
  const body = platformOtpVerifySchema.parse(req.body);
  const db = platformDb();
  const otp = await db.platformOtpRequest.findFirst({ where: { id: body.requestId, email: body.email } });
  if (!otp || otp.consumedAt) throw new AppError('OTP_INVALID', 'Invalid or already used code');
  if (otp.expiresAt < new Date()) throw new AppError('OTP_EXPIRED', 'Code expired');
  const claimed = await db.platformOtpRequest.updateMany({ where: { id: otp.id, consumedAt: null, attempts: { lt: otp.maxAttempts } }, data: { attempts: { increment: 1 } } });
  if (claimed.count === 0) throw new AppError('OTP_EXPIRED', 'Too many attempts. Request a new code.');
  if (!safeEqualHex(pepperedHash(`${otp.id}:${body.code}`), otp.codeHash)) throw new AppError('OTP_INVALID', 'Incorrect code');
  const consumed = await db.platformOtpRequest.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (consumed.count !== 1) throw new AppError('OTP_INVALID', 'Code already used');

  const admin = await db.platformAdmin.findUnique({ where: { email: body.email } });
  if (!admin?.isActive) throw new AppError('UNAUTHENTICATED', 'No active administrator account for this email');
  if (admin.totpEnabledAt && admin.totpSecretEnc) {
    sendOk(res, { mfa: 'totp' as const, mfaToken: await signMfaToken({ sub: admin.id, scope: 'platform', enroll: false }) });
    return;
  }
  const secret = generateTotpSecret();
  await db.platformAdmin.update({ where: { id: admin.id }, data: { totpPendingSecretEnc: encryptScoped(secret, scopeFor(admin.id)) } });
  sendOk(res, { mfa: 'enroll' as const, mfaToken: await signMfaToken({ sub: admin.id, scope: 'platform', enroll: true }), secret, otpauthUrl: otpauthUrl(secret, admin.email, 'Gaming Cafe Platform') });
});

platformAuthRouter.post('/mfa', rateLimit({ name: 'p-mfa', limit: 10, windowSeconds: 600, onRedisError: 'closed' }), async (req, res) => {
  const body = mfaVerifySchema.parse(req.body);
  const claims = await verifyMfaToken(body.mfaToken, 'platform');
  const db = platformDb();
  const admin = await db.platformAdmin.findUnique({ where: { id: claims.sub } });
  if (!admin?.isActive) throw new AppError('UNAUTHENTICATED', 'Please sign in again');
  const enc = claims.enroll ? admin.totpPendingSecretEnc : admin.totpSecretEnc;
  if (!enc) throw new AppError('UNAUTHENTICATED', 'Please sign in again');
  const result = verifyTotp(decryptScoped(enc, scopeFor(admin.id)), body.code, claims.enroll ? null : admin.totpLastStep);
  if (!result.ok) throw new AppError('OTP_INVALID', 'Incorrect authenticator code');
  const updated = await db.platformAdmin.updateMany({
    where: { id: admin.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: result.step } }] },
    data: claims.enroll ? { totpSecretEnc: enc, totpPendingSecretEnc: null, totpEnabledAt: new Date(), totpLastStep: result.step } : { totpLastStep: result.step },
  });
  if (updated.count !== 1) throw new AppError('OTP_INVALID', 'This code was already used. Wait for the next one.');
  const out = await createSession(res, admin.id);
  await platformAudit({ action: claims.enroll ? 'platform.admin.totp_enrolled_and_login' : 'platform.admin.login', adminId: admin.id, targetType: 'platform_admin', targetId: admin.id });
  sendOk(res, out);
});

platformAuthRouter.post('/refresh', async (req, res) => {
  assertCsrf(req);
  const raw = readRefreshCookie(req, 'platform');
  if (!raw) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  const db = platformDb();
  const token = await db.platformRefreshToken.findUnique({ where: { tokenHash: pepperedHash(raw) }, include: { session: { include: { admin: true } } } });
  const fail = () => {
    clearRefreshCookie(res, 'platform');
    return new AppError('UNAUTHENTICATED', 'Session ended. Please sign in again');
  };
  if (!token || token.revokedAt || token.session.revokedAt || token.session.expiresAt < new Date() || !token.session.admin.isActive) throw fail();
  if (token.usedAt) {
    if (Date.now() - token.usedAt.getTime() < REUSE_GRACE_MS) throw new AppError('REFRESH_RACE', 'Retry');
    await db.platformSession.update({ where: { id: token.sessionId }, data: { revokedAt: new Date(), revokeReason: 'refresh_token_reuse' } });
    await platformAudit({ action: 'platform.admin.refresh_reuse_detected', adminId: token.session.adminId, targetType: 'platform_session', targetId: token.sessionId });
    throw fail();
  }
  const fresh = randomToken(32);
  await db.$transaction(async (tx) => {
    const c = await tx.platformRefreshToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
    if (c.count !== 1) throw new AppError('REFRESH_RACE', 'Retry');
    await tx.platformRefreshToken.create({ data: { sessionId: token.sessionId, tokenHash: pepperedHash(fresh), expiresAt: token.session.expiresAt } });
    await tx.platformSession.update({ where: { id: token.sessionId }, data: { lastSeenAt: new Date() } });
  });
  const access = await signAccessToken({ sub: token.session.adminId, sid: token.sessionId, typ: 'platform' });
  setRefreshCookie(res, 'platform', fresh, token.session.expiresAt);
  sendOk(res, { mfa: 'none' as const, accessToken: access.token, accessTokenExpiresAt: access.expiresAt.toISOString(), profile: await profile(token.session.adminId) });
});

platformAuthRouter.post('/logout', async (req, res) => {
  assertCsrf(req);
  const raw = readRefreshCookie(req, 'platform');
  if (raw) {
    const t = await platformDb().platformRefreshToken.findUnique({ where: { tokenHash: pepperedHash(raw) } });
    if (t) await platformDb().platformSession.updateMany({ where: { id: t.sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'logout' } });
  }
  clearRefreshCookie(res, 'platform');
  sendOk(res, { loggedOut: true });
});

/** Authenticates a Super Admin and opens the PLATFORM_ADMIN data path for the rest of the request. */
export function requirePlatformAdmin(...needed: PlatformPermission[]): RequestHandler {
  return async (req, _res, next) => {
    try {
      const claims = await verifyAccessToken(bearerToken(req), 'platform');
      const ctx = requireContext();
      ctx.platformAccess = { actor: { type: 'SYSTEM', job: 'platform-authn' }, reason: 'authenticate platform admin' };
      const session = await platformDb().platformSession.findUnique({ where: { id: claims.sid }, include: { admin: { include: { role: true } } } });
      if (!session || session.revokedAt || session.expiresAt < new Date() || session.adminId !== claims.sub || !session.admin.isActive || !session.admin.totpEnabledAt) {
        throw new AppError('UNAUTHENTICATED', 'Session ended. Please sign in again');
      }
      const permissions = permissionsOf(session.admin.role.permissions);
      const missing = needed.filter((n) => !permissions.includes(n));
      if (missing.length) throw new AppError('FORBIDDEN', 'You do not have permission to do this', { missing });
      ctx.principal = { kind: 'platform_admin', adminId: session.adminId, roleCode: session.admin.role.code, sessionId: session.id, permissions };
      ctx.platformAccess = { actor: { type: 'PLATFORM_ADMIN', adminId: session.adminId }, reason: `${req.method} ${req.baseUrl}${req.path}` };
      next();
    } catch (err) {
      next(err);
    }
  };
}

platformAuthRouter.get('/me', requirePlatformAdmin(), async (_req, res) => {
  const p = requireContext().principal;
  if (p.kind !== 'platform_admin') throw new AppError('UNAUTHENTICATED', 'Sign in required');
  sendOk(res, await profile(p.adminId));
});


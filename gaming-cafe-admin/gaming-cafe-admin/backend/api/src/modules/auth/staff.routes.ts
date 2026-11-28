import { Router, type Response } from 'express';
import { z } from 'zod';
import type { PermissionOverrides } from '@gcs/shared';
import type { StaffProfile } from '@gcs/types';
import { mfaVerifySchema, otpRequestSchema, otpVerifySchema, totpCodeSchema, indianMobile } from '@gcs/validation';
import { assertCsrf, clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../../lib/cookies.js';
import { decryptSecret, encryptSecret, pepperedHash } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { signMfaToken, verifyMfaToken } from '../../lib/jwt.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../../lib/totp.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireTenantHost } from '../../http/middleware/tenant.js';
import { currentContext, requireContext, requireTenant, requireTenantId } from '../../tenancy/context.js';
import { platformDb, withPlatformAccess } from '../../tenancy/platform-db.js';
import { consumeImpersonationTicket } from '../platform/impersonation.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, effectivePermissions, requireStaff } from './middleware.js';
import { otpDeliveryStatus, requestOtp, verifyOtp } from './otp.service.js';
import { createTenantSession, revokeTenantSession, rotateTenantRefresh, type IssuedSession } from './session.service.js';

/**
 * Staff / manager / owner authentication for the Cafe Admin panel.
 * WhatsApp OTP → (TOTP if enabled) → session. Unknown numbers get the same response as staff
 * numbers (no enumeration) but no code is sent.
 */
export const staffAuthRouter: Router = Router();
staffAuthRouter.use(requireTenantHost);

const verifyLimiter = rateLimit({ name: 'staff-otp-verify', limit: 30, windowSeconds: 600, onRedisError: 'closed' });
const mfaLimiter = rateLimit({ name: 'staff-mfa', limit: 10, windowSeconds: 600, onRedisError: 'closed' });

async function activeStaffByPhone(phone: string) {
  const user = await tenantDb().user.findFirst({ where: { phone }, include: { staff: true } });
  const staff = user?.staff;
  return user && staff?.isActive && user.status !== 'BLOCKED' ? { user, staff } : null;
}

async function impersonationOf(sessionId: string | undefined): Promise<StaffProfile['impersonation']> {
  if (!sessionId) return null;
  const s = await tenantDb().userSession.findFirst({ where: { id: sessionId }, select: { impersonatedByAdminId: true, impersonationReason: true, expiresAt: true } });
  if (!s?.impersonatedByAdminId) return null;
  const admin = await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'impersonation' }, reason: 'impersonation banner' }, () => platformDb().platformAdmin.findUnique({ where: { id: s.impersonatedByAdminId! }, select: { name: true } }));
  return { adminName: admin?.name ?? 'Platform support', reason: s.impersonationReason ?? '', expiresAt: s.expiresAt.toISOString() };
}

export async function loadStaffProfile(staffId: string, sessionId?: string): Promise<StaffProfile> {
  const staff = await tenantDb().staff.findUniqueOrThrow({ where: { id: staffId }, include: { user: true } });
  const t = requireTenant();
  const impersonation = await impersonationOf(sessionId ?? (currentContext()?.principal.kind === 'staff' ? (currentContext()!.principal as { sessionId: string }).sessionId : undefined));
  return {
    impersonation,
    staffId: staff.id,
    userId: staff.userId,
    name: staff.user.name,
    phone: staff.user.phone,
    role: staff.role,
    permissions: effectivePermissions(staff.role, staff.permissions as PermissionOverrides | null).filter((p) => !impersonation || p !== 'billing:manage'),
    totpEnabled: Boolean(staff.totpEnabledAt),
    tenant: { id: t.id, slug: t.slug, name: t.name },
  };
}

async function sendSession(res: Response, session: IssuedSession, staffId: string) {
  setRefreshCookie(res, 'staff', session.refreshToken, session.refreshExpiresAt);
  sendOk(res, { mfa: 'none' as const, accessToken: session.accessToken, accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(), profile: await loadStaffProfile(staffId, session.sessionId) });
}

staffAuthRouter.post('/otp/request', async (req, res) => {
  const body = otpRequestSchema.parse(req.body);
  if (body.channel !== 'WHATSAPP') throw new AppError('BAD_REQUEST', 'Staff sign-in uses WhatsApp. Ask the owner if you cannot receive codes.');
  const found = await activeStaffByPhone(body.phone);
  const result = await requestOtp({ phone: body.phone, purpose: 'STAFF_LOGIN', channel: 'WHATSAPP', ip: req.ip, locale: requireTenant().defaultLocale, deliver: Boolean(found) });
  sendOk(res, result, undefined, 202);
});

staffAuthRouter.get('/otp/:id/status', async (req, res) => {
  sendOk(res, await otpDeliveryStatus(z.string().max(40).parse(req.params.id), indianMobile.parse(req.query.phone)));
});

staffAuthRouter.post('/otp/verify', verifyLimiter, async (req, res) => {
  const body = otpVerifySchema.parse(req.body);
  await verifyOtp({ requestId: body.requestId, phone: body.phone, code: body.code, purpose: 'STAFF_LOGIN' });
  const found = await activeStaffByPhone(body.phone);
  if (!found) throw new AppError('UNAUTHENTICATED', 'No active staff account for this number');
  const { user, staff } = found;
  await tenantDb().user.update({ where: { id: user.id }, data: { phoneVerifiedAt: user.phoneVerifiedAt ?? new Date(), lastLoginAt: new Date() } });
  if (staff.totpEnabledAt) {
    sendOk(res, { mfa: 'totp' as const, mfaToken: await signMfaToken({ sub: user.id, scope: 'staff', tid: requireTenantId(), stf: staff.id, enroll: false }) });
    return;
  }
  const session = await createTenantSession({ userId: user.id, kind: 'STAFF', staff: { id: staff.id, role: staff.role } });
  requireContext().principal = { kind: 'staff', userId: user.id, staffId: staff.id, tenantId: requireTenantId(), role: staff.role, sessionId: session.sessionId, permissions: [] };
  await audit({ action: 'staff.login', entityType: 'staff', entityId: staff.id });
  await sendSession(res, session, staff.id);
});

staffAuthRouter.post('/mfa', mfaLimiter, async (req, res) => {
  const body = mfaVerifySchema.parse(req.body);
  const claims = await verifyMfaToken(body.mfaToken, 'staff');
  if (claims.tid !== requireTenantId() || !claims.stf) throw new AppError('UNAUTHENTICATED', 'Please sign in again');
  const db = tenantDb();
  const staff = await db.staff.findFirst({ where: { id: claims.stf, userId: claims.sub, isActive: true } });
  if (!staff?.totpSecretEnc) throw new AppError('UNAUTHENTICATED', 'Please sign in again');
  const result = verifyTotp(decryptSecret(staff.totpSecretEnc, requireTenantId()), body.code, staff.totpLastStep);
  if (!result.ok) throw new AppError('OTP_INVALID', 'Incorrect authenticator code');
  const claimed = await db.staff.updateMany({ where: { id: staff.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: result.step } }] }, data: { totpLastStep: result.step } });
  if (claimed.count !== 1) throw new AppError('OTP_INVALID', 'This code was already used. Wait for the next one.');
  const session = await createTenantSession({ userId: staff.userId, kind: 'STAFF', staff: { id: staff.id, role: staff.role }, mfaVerified: true });
  requireContext().principal = { kind: 'staff', userId: staff.userId, staffId: staff.id, tenantId: requireTenantId(), role: staff.role, sessionId: session.sessionId, permissions: [] };
  await audit({ action: 'staff.login_mfa', entityType: 'staff', entityId: staff.id });
  await sendSession(res, session, staff.id);
});

/**
 * Support access: exchanges the one-time ticket a platform admin got from the Super Admin for a short staff session
 * (as the cafe owner). The ticket is single-use, expires in 60 seconds and is bound to this cafe.
 */
staffAuthRouter.post('/impersonation/exchange', rateLimit({ name: 'imp-exchange', limit: 20, windowSeconds: 600, onRedisError: 'closed' }), async (req, res) => {
  const { ticket } = z.object({ ticket: z.string().min(20).max(200) }).parse(req.body);
  const t = await consumeImpersonationTicket(ticket);
  if (!t || t.tenantId !== requireTenantId()) throw new AppError('UNAUTHENTICATED', 'This support link has expired. Start again from the Super Admin.');
  const staff = await tenantDb().staff.findFirst({ where: { id: t.staffId, isActive: true } });
  if (!staff) throw new AppError('UNAUTHENTICATED', 'The cafe owner account is not active');
  const session = await createTenantSession({ userId: staff.userId, kind: 'STAFF', staff: { id: staff.id, role: staff.role }, mfaVerified: true, impersonation: { adminId: t.adminId, reason: t.reason, lifetimeMs: t.lifetimeMs } });
  requireContext().principal = { kind: 'staff', userId: staff.userId, staffId: staff.id, tenantId: staff.tenantId, role: staff.role, sessionId: session.sessionId, permissions: [], impersonatorId: t.adminId };
  await audit({ action: 'impersonation.started', entityType: 'staff', entityId: staff.id, after: { reason: t.reason, expiresAt: session.refreshExpiresAt.toISOString() } });
  await sendSession(res, session, staff.id);
});

staffAuthRouter.post('/refresh', async (req, res) => {
  assertCsrf(req);
  const raw = readRefreshCookie(req, 'staff');
  if (!raw) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  try {
    const session = await rotateTenantRefresh(raw, 'STAFF');
    await sendSession(res, session, session.staffId!);
  } catch (err) {
    if (err instanceof AppError && err.code === 'UNAUTHENTICATED') clearRefreshCookie(res, 'staff');
    throw err;
  }
});

staffAuthRouter.post('/logout', async (req, res) => {
  assertCsrf(req);
  const raw = readRefreshCookie(req, 'staff');
  if (raw) {
    const token = await tenantDb().refreshToken.findFirst({ where: { tokenHash: pepperedHash(raw) }, select: { sessionId: true } });
    if (token) await revokeTenantSession(token.sessionId, 'logout');
  }
  clearRefreshCookie(res, 'staff');
  sendOk(res, { loggedOut: true });
});

// ---------- authenticated staff self-service ----------
const self: Router = Router();
staffAuthRouter.use(self);
self.use(['/me', '/sessions', '/totp'], requireStaff);

self.get('/me', async (_req, res) => {
  sendOk(res, await loadStaffProfile(currentStaff().staffId));
});

self.get('/sessions', async (_req, res) => {
  const p = currentStaff();
  const sessions = await tenantDb().userSession.findMany({
    where: { staffId: p.staffId, kind: 'STAFF', revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true },
  });
  sendOk(res, sessions.map((s) => ({ ...s, current: s.id === p.sessionId })));
});

self.delete('/sessions/:id', async (req, res) => {
  const p = currentStaff();
  const target = await tenantDb().userSession.findFirst({ where: { id: z.string().max(40).parse(req.params.id), staffId: p.staffId } });
  if (!target) throw new AppError('NOT_FOUND', 'Session not found');
  await revokeTenantSession(target.id, 'user_revoked');
  sendOk(res, { revoked: true });
});

/** Begin TOTP enrolment: returns a fresh secret (stored encrypted as pending until confirmed). */
self.post('/totp/setup', async (_req, res) => {
  const p = currentStaff();
  const staff = await tenantDb().staff.findUniqueOrThrow({ where: { id: p.staffId }, include: { user: true } });
  if (staff.totpEnabledAt) throw new AppError('CONFLICT', 'Two-factor authentication is already enabled');
  const secret = generateTotpSecret();
  await tenantDb().staff.update({ where: { id: staff.id }, data: { totpPendingSecretEnc: encryptSecret(secret, requireTenantId()) } });
  sendOk(res, { secret, otpauthUrl: otpauthUrl(secret, staff.user.phone, requireTenant().name) });
});

self.post('/totp/enable', async (req, res) => {
  const { code } = totpCodeSchema.parse(req.body);
  const p = currentStaff();
  const db = tenantDb();
  const staff = await db.staff.findUniqueOrThrow({ where: { id: p.staffId } });
  if (!staff.totpPendingSecretEnc) throw new AppError('BAD_REQUEST', 'Start setup first');
  const secret = decryptSecret(staff.totpPendingSecretEnc, requireTenantId());
  const result = verifyTotp(secret, code, null);
  if (!result.ok) throw new AppError('OTP_INVALID', 'Incorrect code. Check your authenticator app time settings.');
  await db.staff.update({ where: { id: staff.id }, data: { totpSecretEnc: staff.totpPendingSecretEnc, totpPendingSecretEnc: null, totpEnabledAt: new Date(), totpLastStep: result.step } });
  // Every other session must re-authenticate with the second factor.
  const others = await db.userSession.findMany({ where: { staffId: staff.id, revokedAt: null, NOT: { id: p.sessionId } }, select: { id: true } });
  for (const o of others) await revokeTenantSession(o.id, 'mfa_enabled');
  await db.userSession.update({ where: { id: p.sessionId }, data: { mfaVerifiedAt: new Date() } });
  await audit({ action: 'staff.totp_enabled', entityType: 'staff', entityId: staff.id });
  sendOk(res, { enabled: true, otherSessionsRevoked: others.length });
});

self.post('/totp/disable', async (req, res) => {
  const { code } = totpCodeSchema.parse(req.body);
  const p = currentStaff();
  const db = tenantDb();
  const staff = await db.staff.findUniqueOrThrow({ where: { id: p.staffId } });
  if (!staff.totpSecretEnc) throw new AppError('BAD_REQUEST', 'Two-factor authentication is not enabled');
  const result = verifyTotp(decryptSecret(staff.totpSecretEnc, requireTenantId()), code, staff.totpLastStep);
  if (!result.ok) throw new AppError('OTP_INVALID', 'Incorrect authenticator code');
  await db.staff.update({ where: { id: staff.id }, data: { totpSecretEnc: null, totpEnabledAt: null, totpPendingSecretEnc: null, totpLastStep: null } });
  await audit({ action: 'staff.totp_disabled', entityType: 'staff', entityId: staff.id });
  sendOk(res, { enabled: false });
});

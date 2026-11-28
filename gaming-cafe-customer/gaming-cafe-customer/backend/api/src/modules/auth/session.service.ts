import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { pepperedHash, randomToken } from '../../lib/crypto.js';
import { signAccessToken } from '../../lib/jwt.js';
import { currentContext, requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import type { StaffRole } from '@gcs/types';

/**
 * Tenant sessions (customers and staff). A session owns a chain of single-use refresh tokens.
 * Reusing a consumed refresh token outside a short grace window revokes the session (theft detection).
 */
export const REFRESH_REUSE_GRACE_MS = 15_000;

export type TenantSessionKind = 'CUSTOMER' | 'STAFF';

function sessionLifetimeMs(kind: TenantSessionKind): number {
  return kind === 'CUSTOMER' ? env().CUSTOMER_SESSION_DAYS * 86_400_000 : env().STAFF_SESSION_HOURS * 3_600_000;
}

export interface IssuedSession {
  sessionId: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  accessToken: string;
  accessTokenExpiresAt: Date;
}

async function issueAccess(kind: TenantSessionKind, userId: string, sessionId: string, staff?: { id: string; role: StaffRole }) {
  return signAccessToken({
    sub: userId,
    sid: sessionId,
    tid: requireTenantId(),
    typ: kind === 'CUSTOMER' ? 'customer' : 'staff',
    ...(staff ? { stf: staff.id, role: staff.role } : {}),
  });
}

export async function createTenantSession(input: { userId: string; kind: TenantSessionKind; staff?: { id: string; role: StaffRole }; mfaVerified?: boolean; impersonation?: { adminId: string; reason: string; lifetimeMs: number } }): Promise<IssuedSession> {
  const db = tenantDb();
  const tenantId = requireTenantId();
  const ctx = currentContext();
  const refreshExpiresAt = new Date(Date.now() + (input.impersonation?.lifetimeMs ?? sessionLifetimeMs(input.kind)));
  const refreshToken = randomToken(32);
  const session = await db.$transaction(async (tx) => {
    const s = await tx.userSession.create({
      data: {
        tenantId,
        userId: input.userId,
        kind: input.kind,
        staffId: input.staff?.id ?? null,
        mfaVerifiedAt: input.mfaVerified ? new Date() : null,
        impersonatedByAdminId: input.impersonation?.adminId ?? null,
        impersonationReason: input.impersonation?.reason ?? null,
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
        expiresAt: refreshExpiresAt,
      },
    });
    await tx.refreshToken.create({ data: { tenantId, sessionId: s.id, tokenHash: pepperedHash(refreshToken), expiresAt: refreshExpiresAt } });
    return s;
  });
  const access = await issueAccess(input.kind, input.userId, session.id, input.staff);
  return { sessionId: session.id, refreshToken, refreshExpiresAt, accessToken: access.token, accessTokenExpiresAt: access.expiresAt };
}

/** Rotate a refresh token. Throws UNAUTHENTICATED (and revokes on reuse) or REFRESH_RACE. */
export async function rotateTenantRefresh(rawToken: string, kind: TenantSessionKind): Promise<IssuedSession & { userId: string; staffId: string | null }> {
  const db = tenantDb();
  const tenantId = requireTenantId();
  const token = await db.refreshToken.findFirst({ where: { tokenHash: pepperedHash(rawToken) }, include: { session: { include: { staff: true } } } });
  if (!token || token.session.kind !== kind) throw new AppError('UNAUTHENTICATED', 'Please sign in again');
  const { session } = token;
  if (session.revokedAt || session.expiresAt < new Date() || token.revokedAt || token.expiresAt < new Date()) {
    throw new AppError('UNAUTHENTICATED', 'Session ended. Please sign in again');
  }
  if (token.usedAt) {
    if (Date.now() - token.usedAt.getTime() < REFRESH_REUSE_GRACE_MS) {
      // Two tabs refreshed at once: the browser already holds the newer cookie. Ask the client to retry.
      throw new AppError('REFRESH_RACE', 'Session refreshed in another tab, retry');
    }
    await revokeTenantSession(session.id, 'refresh_token_reuse');
    throw new AppError('UNAUTHENTICATED', 'Session ended for your security. Please sign in again');
  }
  if (kind === 'STAFF' && (!session.staff || !session.staff.isActive)) {
    await revokeTenantSession(session.id, 'staff_inactive');
    throw new AppError('UNAUTHENTICATED', 'Staff access has been removed');
  }

  const newToken = randomToken(32);
  await db.$transaction(async (tx) => {
    const claimed = await tx.refreshToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new AppError('REFRESH_RACE', 'Session refreshed in another tab, retry');
    await tx.refreshToken.create({ data: { tenantId, sessionId: session.id, parentId: token.id, tokenHash: pepperedHash(newToken), expiresAt: session.expiresAt } });
    await tx.userSession.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
  });
  const access = await issueAccess(kind, session.userId, session.id, session.staff ? { id: session.staff.id, role: session.staff.role } : undefined);
  return {
    sessionId: session.id,
    userId: session.userId,
    staffId: session.staffId,
    refreshToken: newToken,
    refreshExpiresAt: session.expiresAt,
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt,
  };
}

export async function revokeTenantSession(sessionId: string, reason: string): Promise<void> {
  const db = tenantDb();
  await db.userSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
  await db.refreshToken.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function revokeAllUserSessions(userId: string, reason: string, kind?: TenantSessionKind): Promise<number> {
  const db = tenantDb();
  const sessions = await db.userSession.findMany({ where: { userId, revokedAt: null, ...(kind ? { kind } : {}) }, select: { id: true } });
  for (const s of sessions) await revokeTenantSession(s.id, reason);
  return sessions.length;
}

export function tenantName(): string {
  return requireTenant().name;
}

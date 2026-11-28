import type { Request, RequestHandler } from 'express';
import { hasPermission, type Permission, type PermissionOverrides } from '@gcs/shared';
import type { Principal } from '@gcs/types';
import { PERMISSIONS } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { requireContext, requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';

export function bearerToken(req: Request): string {
  const header = req.get('authorization');
  const match = header?.match(/^Bearer ([A-Za-z0-9._-]{20,2048})$/);
  if (!match?.[1]) throw new AppError('UNAUTHENTICATED', 'Sign in required');
  return match[1];
}

export function effectivePermissions(role: 'OWNER' | 'MANAGER' | 'STAFF', overrides: PermissionOverrides | null): Permission[] {
  return PERMISSIONS.filter((p) => hasPermission(role, p, overrides ?? undefined));
}

/**
 * Authenticates a tenant request. Verifies the JWT, that it was issued for THIS host's tenant,
 * and that its session is still live in the database (so revocation is immediate).
 */
/**
 * Verifies an access token for the CURRENT tenant context: signature, that it was issued for this tenant,
 * and that its session is still live in the database (so revocation is immediate). Shared by HTTP and
 * the real-time socket handshake.
 */
export async function principalFromToken(token: string, kind: 'customer' | 'staff'): Promise<Principal & { kind: 'customer' | 'staff' }> {
  const claims = await verifyAccessToken(token, kind);
  const tenant = requireTenant();
  if (claims.tid !== tenant.id) throw new AppError('UNAUTHENTICATED', 'This sign-in is not valid for this cafe');
  const session = await tenantDb().userSession.findFirst({
    where: { id: claims.sid },
    include: { user: { select: { id: true, status: true } }, staff: true },
  });
  if (!session || session.revokedAt || session.expiresAt < new Date() || session.userId !== claims.sub) {
    throw new AppError('UNAUTHENTICATED', 'Session ended. Please sign in again');
  }
  if (session.user.status === 'BLOCKED') throw new AppError('FORBIDDEN', 'This account has been blocked. Please contact the cafe.');
  if (kind === 'customer') {
    if (session.kind !== 'CUSTOMER') throw new AppError('UNAUTHENTICATED', 'Invalid session');
    return { kind: 'customer', userId: session.userId, tenantId: tenant.id, sessionId: session.id };
  }
  const staff = session.staff;
  if (session.kind !== 'STAFF' || !staff || staff.id !== claims.stf || !staff.isActive) throw new AppError('UNAUTHENTICATED', 'Staff access has been removed');
  if (staff.totpEnabledAt && !session.mfaVerifiedAt) throw new AppError('MFA_REQUIRED', 'Two-factor verification required');
  return {
    kind: 'staff',
    userId: session.userId,
    staffId: staff.id,
    tenantId: tenant.id,
    role: staff.role,
    sessionId: session.id,
    // Support access by a platform admin: billing stays with the cafe's own staff.
    permissions: effectivePermissions(staff.role, staff.permissions as PermissionOverrides | null).filter((p) => !session.impersonatedByAdminId || p !== 'billing:manage'),
    impersonatorId: session.impersonatedByAdminId ?? null,
  };
}

/** Authenticates a tenant request (see principalFromToken). */
export function authenticate(kind: 'customer' | 'staff'): RequestHandler {
  return async (req, _res, next) => {
    try {
      requireContext().principal = await principalFromToken(bearerToken(req), kind);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireCustomer = authenticate('customer');
export const requireStaff = authenticate('staff');

/** Backend RBAC. Must come after requireStaff. */
export function requirePermission(...needed: Permission[]): RequestHandler {
  return (_req, _res, next) => {
    const p = requireContext().principal;
    if (p.kind !== 'staff') return next(new AppError('FORBIDDEN', 'Staff access required'));
    const missing = needed.filter((n) => !p.permissions.includes(n));
    next(missing.length ? new AppError('FORBIDDEN', 'You do not have permission to do this', { missing }) : undefined);
  };
}

export function currentCustomer() {
  const p = requireContext().principal;
  if (p.kind !== 'customer') throw new AppError('UNAUTHENTICATED', 'Sign in required');
  return p;
}

export function currentStaff() {
  const p = requireContext().principal;
  if (p.kind !== 'staff') throw new AppError('UNAUTHENTICATED', 'Sign in required');
  return p;
}

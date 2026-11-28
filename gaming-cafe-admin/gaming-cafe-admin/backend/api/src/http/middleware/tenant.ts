import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors.js';
import { requireContext } from '../../tenancy/context.js';
import { resolveHost, resolveHostForBilling } from '../../tenancy/resolver.js';

/**
 * Tenant resolution middleware:
 *   validate hostname → resolve tenant → verify status → load settings → set context.
 * The Host header is the ONLY input. tenant_id in bodies, queries or custom headers is never trusted.
 */
/** Paths a billing-locked cafe can still reach: staff sign-in and the subscription/billing screens. */
const BILLING_RECOVERY_PATHS = ['/api/v1/admin/auth/', '/api/v1/admin/billing', '/api/v1/admin/subscription', '/api/v1/admin/permissions'];

export const requireTenantHost: RequestHandler = async (req, _res, next) => {
  try {
    const resolution = await resolveHost(req.headers.host);
    if (resolution.kind !== 'tenant') throw new AppError('TENANT_NOT_FOUND', 'This endpoint is only available on a cafe domain');
    requireContext().tenant = resolution.tenant;
    next();
  } catch (err) {
    if (err instanceof AppError && (err.code === 'TENANT_INACTIVE' || err.code === 'TENANT_SUSPENDED') && BILLING_RECOVERY_PATHS.some((p) => req.originalUrl.startsWith(p))) {
      try {
        const locked = await resolveHostForBilling(req.headers.host);
        if (locked) {
          const ctx = requireContext();
          ctx.tenant = locked.tenant;
          ctx.billingLocked = true;
          return next();
        }
      } catch (inner) {
        return next(inner);
      }
    }
    next(err);
  }
};

/** For platform (super-admin) routes: only reachable on platform.{PLATFORM_DOMAIN}. */
export const requirePlatformHost: RequestHandler = async (req, _res, next) => {
  try {
    const resolution = await resolveHost(req.headers.host);
    if (resolution.kind !== 'platform_admin') throw new AppError('NOT_FOUND', 'Route not found');
    next();
  } catch (err) {
    next(err instanceof AppError && err.code === 'TENANT_NOT_FOUND' ? new AppError('NOT_FOUND', 'Route not found') : err);
  }
};

/** Marketing / self-signup endpoints: only on the platform apex (or www). */
export const requirePlatformRootHost: RequestHandler = async (req, _res, next) => {
  try {
    const resolution = await resolveHost(req.headers.host);
    if (resolution.kind !== 'platform_root') throw new AppError('NOT_FOUND', 'Route not found');
    requireContext().platformAccess = { actor: { type: 'SYSTEM', job: 'onboarding' }, reason: 'public onboarding' };
    next();
  } catch (err) {
    next(err instanceof AppError && err.code === 'TENANT_NOT_FOUND' ? new AppError('NOT_FOUND', 'Route not found') : err);
  }
};

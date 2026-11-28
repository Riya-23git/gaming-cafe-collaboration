import { AppError } from '../lib/errors.js';
import { basePrisma, type BasePrismaClient } from '../lib/prisma.js';
import { currentContext, runWithContext, type PlatformAccess, type RequestContext } from './context.js';

/**
 * The platform (cross-tenant) data path. Only callable inside `withPlatformAccess`, which requires an
 * explicit actor + reason. Super-admin routes and system jobs (hold expiry sweeps, billing) use this.
 */
export function platformDb(): BasePrismaClient {
  const access = currentContext()?.platformAccess;
  if (!access) {
    throw new AppError('FORBIDDEN', 'Platform data access requires an explicit platform access grant');
  }
  return basePrisma();
}

export function withPlatformAccess<T>(access: PlatformAccess, fn: () => T): T {
  const parent = currentContext();
  const ctx: RequestContext = {
    requestId: parent?.requestId ?? `platform-${Date.now()}`,
    principal: parent?.principal ?? { kind: 'anonymous' },
    platformAccess: access,
    ...(parent?.ip ? { ip: parent.ip } : {}),
    ...(parent?.userAgent ? { userAgent: parent.userAgent } : {}),
  };
  // Deliberately drops any tenant from the parent context: platform code must name tenants explicitly.
  return runWithContext(ctx, fn);
}

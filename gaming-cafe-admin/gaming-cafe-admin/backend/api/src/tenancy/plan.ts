import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { requireTenant } from './context.js';

/** Plan feature flags and limits, validated on the backend (UI hiding is cosmetic only). */
export function tenantHasFeature(feature: string): boolean {
  return requireTenant().plan?.features[feature] === true;
}

export function requireFeature(feature: string): RequestHandler {
  return (_req, _res, next) => {
    next(tenantHasFeature(feature) ? undefined : new AppError('FEATURE_NOT_AVAILABLE', `Your plan does not include ${feature}. Upgrade to enable it.`));
  };
}

export type PlanLimit = 'maxBranches' | 'maxStations' | 'maxStaff' | 'maxCustomers';

/** Call before creating a limited resource, passing the current count (inside the same transaction). */
export function assertWithinLimit(limit: PlanLimit, currentCount: number): void {
  const plan = requireTenant().plan;
  if (!plan) throw new AppError('PLAN_LIMIT_REACHED', 'No active plan');
  if (currentCount >= plan.limits[limit]) {
    throw new AppError('PLAN_LIMIT_REACHED', `Your plan allows ${plan.limits[limit]} (${limit.replace('max', '').toLowerCase()}). Upgrade to add more.`, {
      limit,
      allowed: plan.limits[limit],
    });
  }
}

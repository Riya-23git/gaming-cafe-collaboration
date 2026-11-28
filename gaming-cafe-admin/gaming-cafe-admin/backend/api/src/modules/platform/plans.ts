import { Router } from 'express';
import { z } from 'zod';
import { planSchema, planUpdateSchema } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { invalidateTenantCache } from '../../tenancy/resolver.js';
import { platformAudit } from '../audit/audit.js';
import { requirePlatformAdmin } from './auth.js';

export const platformPlansRouter: Router = Router();

type PlanRow = Awaited<ReturnType<ReturnType<typeof platformDb>['plan']['findFirstOrThrow']>>;
export function serializePlan(p: PlanRow, tenantCount?: number) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    monthlyPrice: p.monthlyPrice.toFixed(2),
    annualPrice: p.annualPrice.toFixed(2),
    trialDays: p.trialDays,
    maxBranches: p.maxBranches,
    maxStations: p.maxStations,
    maxStaff: p.maxStaff,
    maxCustomers: p.maxCustomers,
    storageLimitMb: p.storageLimitMb,
    features: p.features as Record<string, boolean>,
    isActive: p.isActive,
    sortOrder: p.sortOrder,
    razorpayPlanIdMonthly: p.razorpayPlanIdMonthly,
    razorpayPlanIdAnnual: p.razorpayPlanIdAnnual,
    ...(tenantCount !== undefined ? { tenantCount } : {}),
  };
}

platformPlansRouter.get('/', requirePlatformAdmin('tenants:read'), async (_req, res) => {
  const plans = await platformDb().plan.findMany({ orderBy: { sortOrder: 'asc' } });
  const counts = await platformDb().tenant.groupBy({ by: ['planId'], _count: true });
  sendOk(res, plans.map((p) => serializePlan(p, counts.find((c) => c.planId === p.id)?._count ?? 0)));
});

platformPlansRouter.post('/', requirePlatformAdmin('plans:write'), async (req, res) => {
  const body = planSchema.parse(req.body);
  const plan = await platformDb().plan.create({ data: body });
  await platformAudit({ action: 'plan.created', targetType: 'plan', targetId: plan.id, metadata: { code: plan.code } });
  sendOk(res, serializePlan(plan), undefined, 201);
});

platformPlansRouter.patch('/:id', requirePlatformAdmin('plans:write'), async (req, res) => {
  const id = z.string().min(10).max(30).parse(req.params.id);
  const body = planUpdateSchema.parse(req.body);
  const before = await platformDb().plan.findUnique({ where: { id } });
  if (!before) throw new AppError('NOT_FOUND', 'Plan not found');
  const plan = await platformDb().plan.update({ where: { id }, data: body });
  // Limits/features are part of each tenant snapshot: refresh every tenant on this plan.
  const tenants = await platformDb().tenant.findMany({ where: { planId: id }, select: { id: true } });
  await Promise.all(tenants.map((t) => invalidateTenantCache(t.id)));
  await platformAudit({ action: 'plan.updated', targetType: 'plan', targetId: id, metadata: { before: serializePlan(before), after: serializePlan(plan) } });
  sendOk(res, serializePlan(plan));
});

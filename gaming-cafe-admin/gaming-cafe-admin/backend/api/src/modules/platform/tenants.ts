import { Router } from 'express';
import { z } from 'zod';
import { changePlanSchema, extendTrialSchema, platformCreateTenantSchema, suspendTenantSchema, tenantListQuery } from '@gcs/validation';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { invalidateTenantCache } from '../../tenancy/resolver.js';
import { platformAudit } from '../audit/audit.js';
import { provisionTenant } from '../onboarding/provision.js';
import { requirePlatformAdmin } from './auth.js';

/** Super Admin tenant management. Every mutation is audited and invalidates the tenant cache. */
export const platformTenantsRouter: Router = Router();

const idParam = (v: unknown) => z.string().min(10).max(30).parse(v);

async function hostsOf(tenantId: string): Promise<string[]> {
  const domains = await platformDb().tenantDomain.findMany({ where: { tenantId }, select: { hostname: true } });
  return domains.map((d) => d.hostname);
}

async function usage(tenantId: string) {
  const db = platformDb();
  const [branches, stations, staff, customers, bookings, payments] = await Promise.all([
    db.branch.count({ where: { tenantId } }),
    db.station.count({ where: { tenantId } }),
    db.staff.count({ where: { tenantId, isActive: true } }),
    db.user.count({ where: { tenantId, staff: { is: null } } }),
    db.booking.count({ where: { tenantId } }),
    db.payment.aggregate({ where: { tenantId, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } }, _sum: { amount: true }, _count: true }),
  ]);
  return { branches, stations, staff, customers, bookings, capturedPayments: payments._count, gmv: (payments._sum.amount ?? 0).toString() };
}

function serializeTenant(t: { id: string; slug: string; name: string; status: string; ownerEmail: string | null; ownerPhone: string | null; trialEndsAt: Date | null; approvedAt: Date | null; suspendedAt: Date | null; suspensionReason: string | null; createdAt: Date; plan: { code: string; name: string } | null }) {
  return {
    id: t.id,
    slug: t.slug,
    name: t.name,
    status: t.status,
    ownerEmail: t.ownerEmail,
    ownerPhone: t.ownerPhone,
    plan: t.plan ? { code: t.plan.code, name: t.plan.name } : null,
    trialEndsAt: t.trialEndsAt?.toISOString() ?? null,
    approvedAt: t.approvedAt?.toISOString() ?? null,
    suspendedAt: t.suspendedAt?.toISOString() ?? null,
    suspensionReason: t.suspensionReason,
    createdAt: t.createdAt.toISOString(),
    url: `https://${t.slug}.${env().PLATFORM_DOMAIN}`,
  };
}

platformTenantsRouter.get('/', requirePlatformAdmin('tenants:read'), async (req, res) => {
  const q = tenantListQuery.parse(req.query);
  const where = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.q ? { OR: [{ name: { contains: q.q } }, { slug: { contains: q.q.toLowerCase() } }, { ownerEmail: { contains: q.q.toLowerCase() } }] } : {}),
  };
  const [rows, total, byStatus] = await Promise.all([
    platformDb().tenant.findMany({ where, include: { plan: { select: { code: true, name: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    platformDb().tenant.count({ where }),
    platformDb().tenant.groupBy({ by: ['status'], _count: true }),
  ]);
  sendOk(res, { items: rows.map(serializeTenant), counts: Object.fromEntries(byStatus.map((b) => [b.status, b._count])) }, { page: q.page, pageSize: q.pageSize, total });
});

platformTenantsRouter.get('/:id', requirePlatformAdmin('tenants:read'), async (req, res) => {
  const id = idParam(req.params.id);
  const t = await platformDb().tenant.findUnique({ where: { id }, include: { plan: { select: { code: true, name: true } } } });
  if (!t) throw new AppError('NOT_FOUND', 'Tenant not found');
  const [domains, subscription, branches, recentAudit] = await Promise.all([
    platformDb().tenantDomain.findMany({ where: { tenantId: id }, select: { hostname: true, type: true, status: true, isPrimary: true, sslStatus: true } }),
    platformDb().tenantSubscription.findFirst({ where: { tenantId: id }, orderBy: { createdAt: 'desc' }, include: { plan: { select: { code: true } } } }),
    platformDb().branch.findMany({ where: { tenantId: id }, select: { id: true, name: true, city: true, isActive: true } }),
    platformDb().platformAuditLog.findMany({ where: { targetTenantId: id }, orderBy: { createdAt: 'desc' }, take: 20, include: { admin: { select: { email: true } } } }),
  ]);
  sendOk(res, {
    ...serializeTenant(t),
    usage: await usage(id),
    domains,
    branches,
    subscription: subscription && { status: subscription.status, planCode: subscription.plan.code, billingCycle: subscription.billingCycle, trialEndsAt: subscription.trialEndsAt, currentPeriodEnd: subscription.currentPeriodEnd },
    audit: recentAudit.map((a) => ({ id: a.id.toString(), action: a.action, by: a.admin?.email ?? 'system', at: a.createdAt.toISOString(), metadata: a.metadata })),
  });
});

platformTenantsRouter.post('/', requirePlatformAdmin('tenants:write'), async (req, res) => {
  const body = platformCreateTenantSchema.parse(req.body);
  const { tenant } = await provisionTenant({ ...body, initialStatus: body.activateImmediately ? 'TRIAL' : 'PENDING' });
  await platformAudit({ action: 'tenant.created', targetTenantId: tenant.id, targetType: 'tenant', targetId: tenant.id, metadata: { slug: tenant.slug, status: tenant.status } });
  const created = await platformDb().tenant.findUniqueOrThrow({ where: { id: tenant.id }, include: { plan: { select: { code: true, name: true } } } });
  sendOk(res, serializeTenant(created), undefined, 201);
});

async function transition(id: string, allowedFrom: string[], data: Record<string, unknown>, action: string, metadata?: object) {
  const db = platformDb();
  const before = await db.tenant.findUnique({ where: { id }, include: { plan: { select: { code: true, name: true } } } });
  if (!before) throw new AppError('NOT_FOUND', 'Tenant not found');
  if (!allowedFrom.includes(before.status)) throw new AppError('INVALID_STATE_TRANSITION', `Cannot ${action.split('.')[1]} a ${before.status.toLowerCase()} tenant`);
  const updated = await db.tenant.update({ where: { id }, data, include: { plan: { select: { code: true, name: true } } } });
  await platformAudit({ action, targetTenantId: id, targetType: 'tenant', targetId: id, metadata: { from: before.status, to: updated.status, ...metadata } });
  await invalidateTenantCache(id, await hostsOf(id));
  return serializeTenant(updated);
}

platformTenantsRouter.post('/:id/approve', requirePlatformAdmin('tenants:approve'), async (req, res) => {
  const id = idParam(req.params.id);
  const t = await platformDb().tenant.findUnique({ where: { id }, include: { plan: true } });
  if (!t) throw new AppError('NOT_FOUND', 'Tenant not found');
  const trialEndsAt = new Date(Date.now() + (t.plan?.trialDays ?? 14) * 86_400_000);
  const out = await transition(id, ['PENDING'], { status: 'TRIAL', approvedAt: new Date(), trialEndsAt }, 'tenant.approved');
  await platformDb().tenantSubscription.updateMany({ where: { tenantId: id, status: 'TRIALING' }, data: { trialEndsAt } });
  sendOk(res, out);
});

platformTenantsRouter.post('/:id/suspend', requirePlatformAdmin('tenants:suspend'), async (req, res) => {
  const { reason } = suspendTenantSchema.parse(req.body);
  sendOk(res, await transition(idParam(req.params.id), ['TRIAL', 'ACTIVE'], { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: reason }, 'tenant.suspended', { reason }));
});

platformTenantsRouter.post('/:id/activate', requirePlatformAdmin('tenants:suspend'), async (req, res) => {
  sendOk(res, await transition(idParam(req.params.id), ['SUSPENDED', 'TRIAL'], { status: 'ACTIVE', suspendedAt: null, suspensionReason: null }, 'tenant.activated'));
});

platformTenantsRouter.post('/:id/extend-trial', requirePlatformAdmin('tenants:write'), async (req, res) => {
  const { days } = extendTrialSchema.parse(req.body);
  const id = idParam(req.params.id);
  const t = await platformDb().tenant.findUnique({ where: { id } });
  if (!t) throw new AppError('NOT_FOUND', 'Tenant not found');
  const base = t.trialEndsAt && t.trialEndsAt > new Date() ? t.trialEndsAt : new Date();
  const trialEndsAt = new Date(base.getTime() + days * 86_400_000);
  const out = await transition(id, ['TRIAL'], { trialEndsAt }, 'tenant.trial_extended', { days, trialEndsAt: trialEndsAt.toISOString() });
  await platformDb().tenantSubscription.updateMany({ where: { tenantId: id, status: 'TRIALING' }, data: { trialEndsAt } });
  sendOk(res, out);
});

platformTenantsRouter.post('/:id/change-plan', requirePlatformAdmin('tenants:write'), async (req, res) => {
  const body = changePlanSchema.parse(req.body);
  const id = idParam(req.params.id);
  const db = platformDb();
  const plan = await db.plan.findUnique({ where: { code: body.planCode } });
  if (!plan?.isActive) throw new AppError('VALIDATION_FAILED', 'Unknown plan');
  const u = await usage(id);
  const over = [
    u.branches > plan.maxBranches && `branches ${u.branches}/${plan.maxBranches}`,
    u.stations > plan.maxStations && `stations ${u.stations}/${plan.maxStations}`,
    u.staff > plan.maxStaff && `staff ${u.staff}/${plan.maxStaff}`,
    u.customers > plan.maxCustomers && `customers ${u.customers}/${plan.maxCustomers}`,
  ].filter(Boolean);
  if (over.length) throw new AppError('PLAN_LIMIT_REACHED', `Current usage exceeds the ${plan.name} plan: ${over.join(', ')}`, { over });
  const out = await transition(id, ['PENDING', 'TRIAL', 'ACTIVE', 'SUSPENDED'], { planId: plan.id }, 'tenant.plan_changed', { planCode: plan.code, billingCycle: body.billingCycle });
  const sub = await db.tenantSubscription.findFirst({ where: { tenantId: id }, orderBy: { createdAt: 'desc' } });
  if (sub) await db.tenantSubscription.update({ where: { id: sub.id }, data: { planId: plan.id, billingCycle: body.billingCycle } });
  sendOk(res, out);
});

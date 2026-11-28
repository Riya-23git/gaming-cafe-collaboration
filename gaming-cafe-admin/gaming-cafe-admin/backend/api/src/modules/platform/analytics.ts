import { Router } from 'express';
import { addMoney, mulMoney, subtractMoney } from '@gcs/shared';
import { platformAdminCreateSchema } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { sendOk } from '../../http/response.js';
import { requireContext } from '../../tenancy/context.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { platformAudit } from '../audit/audit.js';
import { PLATFORM_PERMISSIONS, requirePlatformAdmin } from './auth.js';

/**
 * Super Admin: platform analytics (spec §9) and platform administrator management. Every figure is summed from
 * stored rows; nothing is estimated:
 *  - MRR = Σ over ACTIVE subscriptions of the plan's monthly price (annual price ÷ 12 for yearly billing);
 *  - churn (30 d) = subscriptions that ended in the last 30 days ÷ subscriptions active 30 days ago;
 *  - GMV = payments captured by cafes from their customers (minus processed refunds);
 *  - subscription revenue = SaaS payments the platform actually received.
 */
export const platformAnalyticsRouter: Router = Router();
const db = () => platformDb();
const monthKey = (d: Date) => d.toISOString().slice(0, 7);

platformAnalyticsRouter.get('/analytics', requirePlatformAdmin('tenants:read'), async (req, res) => {
  const { months } = z.object({ months: z.coerce.number().int().min(1).max(24).default(12) }).parse(req.query);
  const now = new Date();
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
  const d30 = new Date(now.getTime() - 30 * 86_400_000);

  const [byStatus, activeSubs, ended30, activeAt30, gmvPayments, gmvRefunds, bookings30, bookingsAll, subPayments, newTenants, trialsEnded, trialsConverted, failedPayments] = await Promise.all([
    db().tenant.groupBy({ by: ['status'], _count: { _all: true } }),
    db().tenantSubscription.findMany({ where: { status: 'ACTIVE' }, select: { billingCycle: true, tenantId: true, plan: { select: { code: true, name: true, monthlyPrice: true, annualPrice: true } } } }),
    db().tenantSubscription.count({ where: { status: { in: ['CANCELLED', 'EXPIRED'] }, cancelledAt: { gte: d30 }, razorpaySubscriptionId: { not: null } } }),
    db().tenantSubscription.count({ where: { razorpaySubscriptionId: { not: null }, currentPeriodStart: { lte: d30 }, OR: [{ cancelledAt: null }, { cancelledAt: { gte: d30 } }], status: { in: ['ACTIVE', 'PAST_DUE', 'GRACE', 'CANCELLED', 'EXPIRED'] } } }),
    db().payment.findMany({ where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] }, capturedAt: { gte: since }, purpose: { not: 'WALLET_TOPUP' } }, select: { amount: true, capturedAt: true } }),
    db().refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: since } }, select: { amount: true, processedAt: true } }),
    db().booking.count({ where: { createdAt: { gte: d30 }, status: { in: ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] } } }),
    db().booking.findMany({ where: { createdAt: { gte: since }, status: { in: ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] } }, select: { createdAt: true } }),
    db().subscriptionPayment.findMany({ where: { createdAt: { gte: since } }, select: { amount: true, status: true, paidAt: true, createdAt: true } }),
    db().tenant.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
    db().tenantSubscription.count({ where: { trialEndsAt: { gte: d30, lte: now } } }),
    db().tenantSubscription.count({ where: { trialEndsAt: { gte: d30, lte: now }, status: 'ACTIVE' } }),
    db().subscriptionPayment.count({ where: { status: 'FAILED', createdAt: { gte: d30 } } }),
  ]);

  const mrrOf = (s: (typeof activeSubs)[number]) => (s.billingCycle === 'ANNUAL' ? mulMoney(s.plan.annualPrice.toFixed(2), 1n, 12n) : s.plan.monthlyPrice.toFixed(2));
  const mrr = addMoney('0.00', ...activeSubs.map(mrrOf));
  const byPlan = new Map<string, { plan: string; subscriptions: number; mrr: string }>();
  for (const s of activeSubs) {
    const v = byPlan.get(s.plan.code) ?? { plan: s.plan.name, subscriptions: 0, mrr: '0.00' };
    byPlan.set(s.plan.code, { ...v, subscriptions: v.subscriptions + 1, mrr: addMoney(v.mrr, mrrOf(s)) });
  }

  const series = new Map<string, { gmv: string; subscriptionRevenue: string; bookings: number; newTenants: number }>();
  for (let i = 0; i < months; i++) series.set(monthKey(new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth() + i, 1))), { gmv: '0.00', subscriptionRevenue: '0.00', bookings: 0, newTenants: 0 });
  const bump = (d: Date | null, f: (v: { gmv: string; subscriptionRevenue: string; bookings: number; newTenants: number }) => void) => {
    const v = d ? series.get(monthKey(d)) : undefined;
    if (v) f(v);
  };
  for (const p of gmvPayments) bump(p.capturedAt, (v) => (v.gmv = addMoney(v.gmv, p.amount.toFixed(2))));
  for (const r of gmvRefunds) bump(r.processedAt, (v) => (v.gmv = subtractMoney(v.gmv, r.amount.toFixed(2))));
  for (const b of bookingsAll) bump(b.createdAt, (v) => (v.bookings += 1));
  for (const s of subPayments.filter((x) => x.status === 'PAID')) bump(s.paidAt ?? s.createdAt, (v) => (v.subscriptionRevenue = addMoney(v.subscriptionRevenue, s.amount.toFixed(2))));
  for (const t of newTenants) bump(t.createdAt, (v) => (v.newTenants += 1));
  const cur = series.get(monthKey(now));

  sendOk(res, {
    tenants: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
    mrr,
    arr: mulMoney(mrr, 12n, 1n),
    activeSubscriptions: activeSubs.length,
    payingTenants: new Set(activeSubs.map((s) => s.tenantId)).size,
    churn30dPercent: activeAt30 ? Math.round((ended30 / activeAt30) * 1000) / 10 : 0,
    churned30d: ended30,
    trialConversion30d: { ended: trialsEnded, converted: trialsConverted, percent: trialsEnded ? Math.round((trialsConverted / trialsEnded) * 1000) / 10 : 0 },
    failedPayments30d: failedPayments,
    bookings30d: bookings30,
    gmvThisMonth: cur?.gmv ?? '0.00',
    subscriptionRevenueThisMonth: cur?.subscriptionRevenue ?? '0.00',
    byPlan: [...byPlan.values()].sort((a, b) => Number(b.mrr) - Number(a.mrr)),
    series: [...series].map(([month, v]) => ({ month, ...v })),
  });
});

/** SaaS payments across cafes (Super Admin billing view). */
platformAnalyticsRouter.get('/billing/payments', requirePlatformAdmin('tenants:read'), async (req, res) => {
  const q = z.object({ status: z.enum(['PAID', 'FAILED', 'REFUNDED']).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) }).parse(req.query);
  const where = q.status ? { status: q.status } : {};
  const [rows, total] = await Promise.all([
    db().subscriptionPayment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { tenant: { select: { name: true, slug: true } }, subscription: { select: { plan: { select: { name: true } }, billingCycle: true } } } }),
    db().subscriptionPayment.count({ where }),
  ]);
  sendOk(
    res,
    rows.map((r) => ({ id: r.id, tenant: r.tenant, plan: r.subscription.plan.name, cycle: r.subscription.billingCycle, amount: r.amount.toFixed(2), status: r.status, failureReason: r.failureReason, razorpayPaymentId: r.razorpayPaymentId, invoiceId: r.razorpayInvoiceId, paidAt: r.paidAt, createdAt: r.createdAt })),
    { page: q.page, pageSize: q.pageSize, total },
  );
});

platformAnalyticsRouter.get('/billing/subscriptions', requirePlatformAdmin('tenants:read'), async (req, res) => {
  const { status } = z.object({ status: z.enum(['TRIALING', 'ACTIVE', 'PAST_DUE', 'GRACE', 'CANCELLED', 'EXPIRED']).optional() }).parse(req.query);
  const rows = await db().tenantSubscription.findMany({ where: status ? { status } : {}, orderBy: { updatedAt: 'desc' }, take: 200, include: { tenant: { select: { id: true, name: true, slug: true, status: true } }, plan: { select: { name: true } } } });
  sendOk(res, rows.map((r) => ({ id: r.id, tenant: r.tenant, plan: r.plan.name, status: r.status, billingCycle: r.billingCycle, online: Boolean(r.razorpaySubscriptionId), currentPeriodEnd: r.currentPeriodEnd, trialEndsAt: r.trialEndsAt, graceEndsAt: r.graceEndsAt, cancelAtPeriodEnd: r.cancelAtPeriodEnd })));
});

/* ------------------------------------------------------------------ platform admins --------------------------------- */

platformAnalyticsRouter.get('/admins', requirePlatformAdmin('admins:manage'), async (_req, res) => {
  const [admins, roles] = await Promise.all([
    db().platformAdmin.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, email: true, name: true, isActive: true, totpEnabledAt: true, lastLoginAt: true, createdAt: true, role: { select: { id: true, code: true, name: true } } } }),
    db().platformRole.findMany({ orderBy: { name: 'asc' }, select: { id: true, code: true, name: true, permissions: true } }),
  ]);
  sendOk(res, { admins: admins.map((a) => ({ ...a, mfaEnrolled: Boolean(a.totpEnabledAt), totpEnabledAt: undefined })), roles, permissions: PLATFORM_PERMISSIONS });
});

platformAnalyticsRouter.post('/admins', requirePlatformAdmin('admins:manage'), async (req, res) => {
  const body = platformAdminCreateSchema.parse(req.body);
  if (!(await db().platformRole.findUnique({ where: { id: body.roleId } }))) throw new AppError('NOT_FOUND', 'Role not found');
  try {
    const a = await db().platformAdmin.create({ data: { email: body.email, name: body.name, roleId: body.roleId }, select: { id: true, email: true, name: true } });
    await platformAudit({ action: 'platform.admin.created', targetType: 'platform_admin', targetId: a.id, metadata: { email: a.email, roleId: body.roleId } });
    sendOk(res, a, undefined, 201);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AppError('CONFLICT', 'An administrator with this email already exists', [{ path: 'email', message: 'Taken' }]);
    throw e;
  }
});

platformAnalyticsRouter.patch('/admins/:id', requirePlatformAdmin('admins:manage'), async (req, res) => {
  const body = z.object({ roleId: z.string().min(10).max(30).optional(), isActive: z.boolean().optional(), resetMfa: z.literal(true).optional() }).parse(req.body);
  const id = String((req.params as { id?: string }).id ?? '');
  const me = requireContext().principal;
  if (me.kind === 'platform_admin' && me.adminId === id && (body.isActive === false || body.roleId)) throw new AppError('CONFLICT', 'You cannot deactivate yourself or change your own role');
  const a = await db().platformAdmin.findUnique({ where: { id }, include: { role: true } });
  if (!a) throw new AppError('NOT_FOUND', 'Administrator not found');
  if (body.roleId && !(await db().platformRole.findUnique({ where: { id: body.roleId } }))) throw new AppError('NOT_FOUND', 'Role not found');
  // The platform must keep at least one active full administrator.
  if ((body.isActive === false || body.roleId) && Array.isArray(a.role.permissions) && (a.role.permissions as string[]).includes('*')) {
    const others = await db().platformAdmin.count({ where: { id: { not: id }, isActive: true, role: { code: a.role.code } } });
    if (!others) throw new AppError('CONFLICT', 'Keep at least one active Super Admin');
  }
  await db().platformAdmin.update({ where: { id }, data: { ...(body.roleId ? { roleId: body.roleId } : {}), ...(body.isActive !== undefined ? { isActive: body.isActive } : {}), ...(body.resetMfa ? { totpSecretEnc: null, totpEnabledAt: null, totpPendingSecretEnc: null, totpLastStep: null } : {}) } });
  if (body.isActive === false || body.resetMfa || body.roleId) await db().platformSession.updateMany({ where: { adminId: id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'admin_changed' } });
  await platformAudit({ action: 'platform.admin.updated', targetType: 'platform_admin', targetId: id, metadata: body });
  sendOk(res, { updated: true });
});

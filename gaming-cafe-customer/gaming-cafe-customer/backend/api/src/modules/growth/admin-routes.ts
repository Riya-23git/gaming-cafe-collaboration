import { Router } from 'express';
import { adminMembershipSaleSchema, adminRegistrationCancelSchema, reportQuerySchema } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireFeature } from '../../tenancy/plan.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { idParam, plain } from '../admin/crud.js';
import { csvTable } from './csv.js';
import { analytics, analyticsCsv, analyticsPdf, analyticsXlsx } from './analytics.js';
import { audit } from '../audit/audit.js';
import { accessibleBranchIds } from '../ops/common.js';
import { sellMembership } from './memberships.js';
import { cancelRegistration } from './tournaments.js';

/** Cafe Admin: membership sales and members, tournament entries, waitlist, referrals. */
export const growthAdminRouter: Router = Router();
const db = () => tenantDb();

growthAdminRouter.post('/customers/:id/memberships', requireFeature('memberships'), requirePermission('pos:operate'), async (req, res) => {
  const body = adminMembershipSaleSchema.parse(req.body);
  sendOk(res, await sellMembership({ userId: idParam(req), planId: body.planId, method: body.method, ...(body.reference ? { reference: body.reference } : {}), ...(body.passKey ? { passKey: body.passKey } : {}), staffId: currentStaff().staffId }), undefined, 201);
});

growthAdminRouter.get('/memberships', requireFeature('memberships'), requirePermission('customer:view'), async (req, res) => {
  const q = z.object({ status: z.enum(['ACTIVE', 'EXPIRED', 'CANCELLED']).optional(), kind: z.enum(['pass', 'plan']).optional(), page: z.coerce.number().int().min(1).default(1) }).parse(req.query);
  // kind=pass: game pass holders only; kind=plan: memberships only.
  const kind = q.kind ? { membershipPlan: { isGamePass: q.kind === 'pass' } } : {};
  // A membership or pass whose days are over counts as expired even before anything marks it so.
  const now = new Date();
  const byStatus = q.status === 'ACTIVE' ? { status: 'ACTIVE' as const, endsAt: { gt: now } } : q.status === 'EXPIRED' ? { OR: [{ status: 'EXPIRED' as const }, { status: 'ACTIVE' as const, endsAt: { lte: now } }] } : q.status ? { status: q.status } : {};
  const where = { ...kind, ...byStatus };
  const [rows, total, active, revenue] = await Promise.all([
    db().userMembership.findMany({ where, orderBy: { endsAt: 'asc' }, skip: (q.page - 1) * 50, take: 50, include: { user: { select: { id: true, name: true, phone: true } }, membershipPlan: { select: { name: true, includedHours: true } } } }),
    db().userMembership.count({ where }),
    db().userMembership.count({ where: { ...kind, status: 'ACTIVE', endsAt: { gt: new Date() } } }),
    db().payment.aggregate({ where: { purpose: 'MEMBERSHIP', status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } }, _sum: { amount: true, amountRefunded: true } }),
  ]);
  sendOk(res, { rows: plain(rows.map((r) => (r.status === 'ACTIVE' && r.endsAt <= now ? { ...r, status: 'EXPIRED' as const } : r))), active, revenue: ((Number(revenue._sum.amount ?? 0) - Number(revenue._sum.amountRefunded ?? 0))).toFixed(2) }, { page: q.page, pageSize: 50, total });
});

growthAdminRouter.get('/tournaments/:id/registrations', requireFeature('tournaments'), requirePermission('customer:view'), async (req, res) => {
  const t = await db().tournament.findFirst({ where: { id: idParam(req) }, select: { id: true, title: true, maxSlots: true, registeredCount: true, entryFee: true, format: true, teamSize: true } });
  if (!t) throw new AppError('NOT_FOUND', 'Tournament not found');
  const rows = await db().tournamentRegistration.findMany({
    where: { tournamentId: t.id },
    orderBy: { createdAt: 'asc' },
    include: { user: { select: { name: true, phone: true } }, team: { select: { name: true, members: true } }, payment: { select: { method: true, status: true, amount: true, amountRefunded: true } } },
  });
  if (req.query.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="registrations-${t.id}.csv"`);
    res.send(
      csvTable(
        ['Status', 'Player', 'Phone', 'Gamer tag', 'Team', 'Team mates', 'Paid', 'Registered at'],
        rows.map((r) => [r.status, r.user.name, r.user.phone, r.gamerTag, r.team?.name ?? '', ((r.team?.members ?? []) as Array<{ name: string }>).map((m) => m.name).join('; '), r.payment ? `${r.payment.amount.toFixed(2)} (${r.payment.status})` : '0.00', r.createdAt.toISOString()]),
      ),
    );
    return;
  }
  sendOk(res, { tournament: plain(t), registrations: plain(rows) });
});

growthAdminRouter.post('/tournament-registrations/:id/cancel', requireFeature('tournaments'), requirePermission('booking:refund'), async (req, res) => {
  const body = adminRegistrationCancelSchema.parse(req.body);
  sendOk(res, await cancelRegistration(idParam(req), { type: 'STAFF', id: currentStaff().staffId }, { reason: body.reason, refund: body.refund }));
});

growthAdminRouter.get('/waitlist', requirePermission('booking:view'), async (req, res) => {
  const q = z.object({ status: z.enum(['WAITING', 'NOTIFIED', 'CONVERTED', 'EXPIRED', 'CANCELLED']).optional() }).parse(req.query);
  const rows = await db().waitlist.findMany({
    where: q.status ? { status: q.status } : { desiredStartAt: { gt: new Date(Date.now() - 86_400_000) } },
    orderBy: [{ desiredStartAt: 'asc' }, { createdAt: 'asc' }],
    take: 200,
    include: { user: { select: { name: true } }, station: { select: { name: true } }, branch: { select: { name: true } } },
  });
  sendOk(res, plain(rows));
});

growthAdminRouter.post('/waitlist/:id/cancel', requirePermission('booking:manage'), async (req, res) => {
  const r = await db().waitlist.updateMany({ where: { id: idParam(req), status: { in: ['WAITING', 'NOTIFIED'] } }, data: { status: 'CANCELLED' } });
  if (!r.count) throw new AppError('NOT_FOUND', 'Waitlist entry not found');
  sendOk(res, { status: 'CANCELLED' });
});

growthAdminRouter.get('/referrals', requirePermission('customer:view'), async (_req, res) => {
  const [referred, rewarded, top] = await Promise.all([
    db().user.count({ where: { referredById: { not: null } } }),
    db().user.count({ where: { referralRewardedAt: { not: null } } }),
    db().user.groupBy({ by: ['referredById'], where: { referredById: { not: null } }, _count: { _all: true }, orderBy: { _count: { referredById: 'desc' } }, take: 10 }),
  ]);
  const people = await db().user.findMany({ where: { id: { in: top.map((t) => t.referredById!) } }, select: { id: true, name: true, phone: true } });
  sendOk(res, { referred, rewarded, top: top.map((t) => ({ ...people.find((p) => p.id === t.referredById), invited: t._count._all })) });
});

/** Advanced reports with comparison; CSV, Excel and PDF exports (exports need report:export). */
growthAdminRouter.get('/reports/analytics', requireFeature('advancedReports'), requirePermission('finance:view'), async (req, res) => {
  const q = reportQuerySchema.parse(req.query);
  const a = await analytics(q, await accessibleBranchIds());
  if (q.format === 'json') {
    sendOk(res, a);
    return;
  }
  if (!currentStaff().permissions.includes('report:export')) throw new AppError('FORBIDDEN', 'You cannot export reports');
  await audit({ action: 'report.exported', entityType: 'report', after: { report: 'analytics', from: q.from, to: q.to, format: q.format } });
  const name = `report-${q.from}-to-${q.to}`;
  res.setHeader('Cache-Control', 'private, no-store');
  if (q.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    res.send(analyticsCsv(a));
  } else if (q.format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(await analyticsXlsx(a));
  } else {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
    res.send(await analyticsPdf(a));
  }
});

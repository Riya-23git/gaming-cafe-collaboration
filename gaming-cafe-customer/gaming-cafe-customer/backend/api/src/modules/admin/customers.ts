import { Router } from 'express';
import { csvTable } from '../growth/csv.js';
import { customerBlockSchema, customerListQuerySchema, customerUpdateSchema } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { revokeAllUserSessions } from '../auth/session.service.js';
import { idParam, plain } from './crud.js';

/** Customer CRM. All figures are computed from real bookings, payments and ledgers. */
export const customersRouter: Router = Router();

customersRouter.get('/customers', requirePermission('customer:view'), async (req, res) => {
  const q = customerListQuerySchema.parse(req.query);
  const now = new Date();
  const since = new Date(now.getTime() - q.inactiveDays * 86_400_000);
  const db = tenantDb();
  const segment =
    q.segment === 'members'
      ? { userMemberships: { some: { status: 'ACTIVE' as const, startsAt: { lte: now }, endsAt: { gt: now } } } }
      : q.segment === 'inactive'
        ? { bookings: { some: { status: 'COMPLETED' as const }, none: { startAt: { gte: since }, status: { in: ['COMPLETED' as const, 'CONFIRMED' as const, 'IN_PROGRESS' as const] } } } }
        : q.segment === 'consented'
          ? { marketingConsent: true, whatsappOptIn: true }
          : q.segment === 'blocked'
            ? { status: 'BLOCKED' as const }
            : q.segment === 'birthday_month'
              ? { dateOfBirth: { not: null } }
              : {};
  const where = {
    staff: { is: null },
    ...segment,
    ...(q.q ? { OR: [{ phone: { contains: q.q.replace(/\s/g, '') } }, { name: { contains: q.q } }, { email: { contains: q.q.toLowerCase() } }] } : {}),
  };
  const select = { id: true, phone: true, name: true, email: true, status: true, loyaltyPoints: true, walletBalance: true, dateOfBirth: true, marketingConsent: true, lastLoginAt: true, createdAt: true, _count: { select: { bookings: true } } } as const;
  const month = now.getUTCMonth();
  const birthdayFilter = <T extends { dateOfBirth: Date | null }>(rows: T[]) => (q.segment === 'birthday_month' ? rows.filter((r) => r.dateOfBirth && r.dateOfBirth.getUTCMonth() === month) : rows);
  if (q.format === 'csv') {
    if (!currentStaff().permissions.includes('report:export')) throw new AppError('FORBIDDEN', 'You cannot export customers');
    const rows = birthdayFilter(await db.user.findMany({ where, orderBy: { createdAt: 'desc' }, take: 20_000, select }));
    await audit({ action: 'customers.exported', entityType: 'user', after: { segment: q.segment, count: rows.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="customers-${q.segment}.csv"`);
    res.send(csvTable(['Name', 'Phone', 'Email', 'Status', 'Bookings', 'Points', 'Wallet', 'Birthday', 'Marketing consent', 'Joined'], rows.map((r) => [r.name, r.phone, r.email, r.status, r._count.bookings, r.loyaltyPoints, r.walletBalance.toFixed(2), r.dateOfBirth?.toISOString().slice(0, 10) ?? '', r.marketingConsent ? 'yes' : 'no', r.createdAt.toISOString().slice(0, 10)])));
    return;
  }
  if (q.segment === 'birthday_month') {
    const all = birthdayFilter(await db.user.findMany({ where, orderBy: { createdAt: 'desc' }, take: 5000, select }));
    const page = all.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
    sendOk(res, plain(page.map(({ _count, ...r }) => ({ ...r, bookingCount: _count.bookings }))), { page: q.page, pageSize: q.pageSize, total: all.length });
    return;
  }
  const [rows, total] = await Promise.all([db.user.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select }), db.user.count({ where })]);
  sendOk(res, plain(rows.map(({ _count, ...r }) => ({ ...r, bookingCount: _count.bookings }))), { page: q.page, pageSize: q.pageSize, total });
});

customersRouter.get('/customers/:id', requirePermission('customer:view'), async (req, res) => {
  const id = idParam(req);
  const db = tenantDb();
  const user = await db.user.findFirst({ where: { id } });
  if (!user) throw new AppError('NOT_FOUND', 'Customer not found');
  const [bookings, spend, completed, membership, recentBookings] = await Promise.all([
    db.booking.count({ where: { userId: id } }),
    db.payment.aggregate({ where: { userId: id, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } }, _sum: { amount: true, amountRefunded: true } }),
    db.booking.aggregate({ where: { userId: id, status: 'COMPLETED' }, _sum: { durationMinutes: true } }),
    db.userMembership.findFirst({ where: { userId: id, status: 'ACTIVE', endsAt: { gt: new Date() } }, include: { membershipPlan: { select: { name: true } } } }),
    db.booking.findMany({ where: { userId: id }, orderBy: { startAt: 'desc' }, take: 10, select: { id: true, bookingNumber: true, startAt: true, durationMinutes: true, status: true, total: true, station: { select: { name: true } } } }),
  ]);
  const gross = spend._sum.amount ?? null;
  const refunded = spend._sum.amountRefunded ?? null;
  sendOk(res, {
    ...(plain(user) as object),
    stats: {
      bookings,
      totalSpend: gross ? gross.minus(refunded ?? 0).toFixed(2) : '0.00',
      gamingHours: Number(((completed._sum.durationMinutes ?? 0) / 60).toFixed(1)),
    },
    membership: membership ? { plan: membership.membershipPlan.name, endsAt: membership.endsAt.toISOString(), hoursRemaining: membership.hoursRemaining.toFixed(2) } : null,
    recentBookings: plain(recentBookings),
  });
});

customersRouter.put('/customers/:id', requirePermission('customer:manage'), async (req, res) => {
  const id = idParam(req);
  const body = customerUpdateSchema.parse(req.body);
  const db = tenantDb();
  const before = await db.user.findFirst({ where: { id } });
  if (!before) throw new AppError('NOT_FOUND', 'Customer not found');
  const user = await db.user.update({
    where: { id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.crmNotes !== undefined ? { crmNotes: body.crmNotes } : {}),
      ...(body.dateOfBirth !== undefined ? { dateOfBirth: body.dateOfBirth ? new Date(`${body.dateOfBirth}T00:00:00Z`) : null } : {}),
    },
  });
  await audit({ action: 'customer.updated', entityType: 'user', entityId: id, before: { name: before.name, dateOfBirth: before.dateOfBirth }, after: { name: user.name, dateOfBirth: user.dateOfBirth } });
  sendOk(res, plain(user));
});

customersRouter.post('/customers/:id/block', requirePermission('customer:manage'), async (req, res) => {
  const id = idParam(req);
  const body = customerBlockSchema.parse(req.body);
  const db = tenantDb();
  const user = await db.user.findFirst({ where: { id }, include: { staff: true } });
  if (!user) throw new AppError('NOT_FOUND', 'Customer not found');
  if (user.staff) throw new AppError('CONFLICT', 'Manage staff accounts from Staff');
  if (body.blocked && !body.reason) throw new AppError('VALIDATION_FAILED', 'A reason is required', [{ path: 'reason', message: 'Required' }]);
  await db.user.update({ where: { id }, data: { status: body.blocked ? 'BLOCKED' : 'ACTIVE', blockedReason: body.blocked ? body.reason : null } });
  if (body.blocked) await revokeAllUserSessions(id, 'blocked_by_cafe', 'CUSTOMER');
  await audit({ action: body.blocked ? 'customer.blocked' : 'customer.unblocked', entityType: 'user', entityId: id, after: { reason: body.reason ?? null } });
  sendOk(res, { blocked: body.blocked });
});

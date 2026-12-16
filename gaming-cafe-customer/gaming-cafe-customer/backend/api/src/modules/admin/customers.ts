import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { csvTable } from '../growth/csv.js';
import { addMoney, bookingMoney, bookingPaymentStatus, compareMoney } from '@gcs/shared';
import { customerBlockSchema, customerListQuerySchema, customerUpdateSchema, indianMobile, isoDate } from '@gcs/validation';
import { z } from 'zod';
import { requireTenantId } from '../../tenancy/context.js';
import { assertWithinLimit } from '../../tenancy/plan.js';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { revokeAllUserSessions } from '../auth/session.service.js';
import { idParam, plain } from './crud.js';
import { paymentPurposeLabeller } from '../growth/memberships.js';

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
  const [bookings, spend, completed, membership, recentBookings, liveBookings, cancellations, payments, sources] = await Promise.all([
    db.booking.count({ where: { userId: id } }),
    db.payment.aggregate({ where: { userId: id, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] }, purpose: { not: 'WALLET_TOPUP' } }, _sum: { amount: true, amountRefunded: true } }),
    db.booking.aggregate({ where: { userId: id, status: 'COMPLETED' }, _sum: { durationMinutes: true } }),
    db.userMembership.findFirst({ where: { userId: id, status: 'ACTIVE', endsAt: { gt: new Date() } }, include: { membershipPlan: { select: { name: true, isGamePass: true } } } }),
    db.booking.findMany({ where: { userId: id }, orderBy: { startAt: 'desc' }, take: 25, select: { id: true, bookingNumber: true, startAt: true, durationMinutes: true, status: true, source: true, total: true, amountPaid: true, amountRefunded: true, station: { select: { name: true } } } }),
    db.booking.findMany({ where: { userId: id, status: { in: ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'] }, total: { gt: 0 } }, select: { id: true, bookingNumber: true, startAt: true, status: true, total: true, amountPaid: true, amountRefunded: true } }),
    db.booking.findMany({ where: { userId: id, status: { in: ['CANCELLED', 'NO_SHOW'] } }, orderBy: { startAt: 'desc' }, take: 25, select: { id: true, bookingNumber: true, startAt: true, status: true, cancelReason: true, cancelledAt: true, total: true, amountPaid: true, amountRefunded: true } }),
    db.payment.findMany({ where: { userId: id, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, orderBy: { capturedAt: 'desc' }, take: 25, select: { id: true, method: true, purpose: true, amount: true, amountRefunded: true, status: true, capturedAt: true, receivedById: true, metadata: true, booking: { select: { id: true, bookingNumber: true } } } }),
    db.booking.groupBy({ by: ['source'], where: { userId: id }, _count: { _all: true } }),
  ]);
  const purposeOf = await paymentPurposeLabeller(payments);
  const gross = spend._sum.amount ?? null;
  const refunded = spend._sum.amountRefunded ?? null;
  const owing = liveBookings.map((b) => ({ ...b, ...bookingMoney(b) })).filter((b) => compareMoney(b.outstanding, '0.00') > 0);
  const staffIds = [...new Set(payments.map((p) => p.receivedById).filter((x): x is string => Boolean(x)))];
  const staff = staffIds.length ? await db.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, user: { select: { name: true } } } }) : [];
  sendOk(res, {
    ...(plain(user) as object),
    stats: {
      bookings,
      totalSpend: gross ? gross.minus(refunded ?? 0).toFixed(2) : '0.00',
      gamingHours: Number(((completed._sum.durationMinutes ?? 0) / 60).toFixed(1)),
      outstanding: addMoney('0.00', ...owing.map((b) => b.outstanding)),
      outstandingBookings: owing.length,
      cancelled: cancellations.filter((c) => c.status === 'CANCELLED').length,
      noShows: cancellations.filter((c) => c.status === 'NO_SHOW').length,
      bySource: Object.fromEntries(sources.map((s) => [s.source, s._count._all])),
    },
    membership: membership ? { plan: membership.membershipPlan.name, isGamePass: membership.membershipPlan.isGamePass, endsAt: membership.endsAt.toISOString(), hoursRemaining: membership.hoursRemaining.toFixed(2) } : null,
    recentBookings: recentBookings.map((b) => ({ ...(plain(b) as object), ...bookingMoney(b), paymentStatus: bookingPaymentStatus(b) })),
    outstandingBookings: owing.map((b) => ({ id: b.id, bookingNumber: b.bookingNumber, startAt: b.startAt, status: b.status, total: b.total, paid: b.paid, outstanding: b.outstanding })),
    cancellations: plain(cancellations),
    payments: payments.map((p) => ({ ...(plain(p) as object), purpose: purposeOf(p), reference: (p.metadata as { reference?: string } | null)?.reference ?? null, receivedByName: staff.find((s) => s.id === p.receivedById)?.user.name ?? (p.receivedById ? 'Former staff' : 'Online') })),
  });
});

const customerCreateSchema = z.object({
  phone: indianMobile,
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(190).nullable().optional(),
  dateOfBirth: isoDate.nullable().optional(),
  crmNotes: z.string().trim().max(5000).nullable().optional(),
});

/** Register a customer from the front desk (phone is the identity; an existing phone is returned, not duplicated). */
customersRouter.post('/customers', requirePermission('customer:manage'), async (req, res) => {
  const body = customerCreateSchema.parse(req.body);
  const db = tenantDb();
  const existing = await db.user.findFirst({ where: { phone: body.phone }, select: { id: true, staff: { select: { id: true } } } });
  if (existing) throw new AppError('CONFLICT', 'A customer with this phone number already exists', [{ path: 'phone', message: 'Already registered' }]);
  if (body.email && (await db.user.findFirst({ where: { email: body.email }, select: { id: true } }))) throw new AppError('CONFLICT', 'This email is already used by another customer', [{ path: 'email', message: 'Already used' }]);
  assertWithinLimit('maxCustomers', await db.user.count());
  const user = await db.user.create({
    data: { tenantId: requireTenantId(), phone: body.phone, name: body.name, email: body.email ?? null, dateOfBirth: body.dateOfBirth ? new Date(`${body.dateOfBirth}T00:00:00Z`) : null, crmNotes: body.crmNotes ?? null, referralCode: randomBytes(4).toString('hex').toUpperCase() },
  });
  await audit({ action: 'customer.registered_at_counter', entityType: 'user', entityId: user.id, after: { phone: body.phone, name: body.name } });
  sendOk(res, plain(user), undefined, 201);
});

/* ------------------------------------------------- New booking: verify / register the customer ------------------ */

const deskCustomerSchema = z.object({
  name: z.string().transform((v) => v.trim().replace(/\s+/g, ' ')).pipe(z.string().min(2, 'Enter the customer name').max(120)),
  phone: indianMobile,
});
const sameName = (a: string | null, b: string) => (a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === b.toLowerCase();
const deskView = (u: { id: string; name: string | null; phone: string; status: string }) => ({ id: u.id, name: u.name, phone: u.phone, status: u.status });

/**
 * New booking, step 1: does this name + mobile belong to an existing customer? Read-only: nothing is saved here.
 *  FOUND          → same mobile and same name (case and extra spaces ignored), or the record has no name yet
 *  NOT_FOUND      → no customer with this mobile: the desk may register them
 *  NAME_MISMATCH  → the mobile belongs to someone with another name: never create a second customer
 *  BLOCKED        → the customer exists but is blocked from booking
 */
customersRouter.post('/customers-verify', requirePermission('booking:manage'), async (req, res) => {
  const body = deskCustomerSchema.parse(req.body);
  const u = await tenantDb().user.findFirst({ where: { phone: body.phone }, select: { id: true, name: true, phone: true, status: true, staff: { select: { id: true } } } });
  if (!u) return sendOk(res, { result: 'NOT_FOUND' as const, customer: null });
  if (u.status === 'BLOCKED') return sendOk(res, { result: 'BLOCKED' as const, customer: deskView(u) });
  if (u.name && !sameName(u.name, body.name)) return sendOk(res, { result: 'NAME_MISMATCH' as const, customer: deskView(u) });
  sendOk(res, { result: 'FOUND' as const, customer: deskView(u) });
});

/** New booking, step 2 (only after NOT_FOUND): saves the name + mobile once. A mobile that exists is never duplicated. */
customersRouter.post('/customers-register', requirePermission('booking:manage'), async (req, res) => {
  const body = deskCustomerSchema.parse(req.body);
  const db = tenantDb();
  const conflict = () => new AppError('CONFLICT', 'This mobile number is already registered to a customer. Please verify the customer details.', [{ path: 'phone', message: 'Already registered' }]);
  if (await db.user.findFirst({ where: { phone: body.phone }, select: { id: true } })) throw conflict();
  assertWithinLimit('maxCustomers', await db.user.count());
  let user;
  try {
    user = await db.user.create({ data: { tenantId: requireTenantId(), phone: body.phone, name: body.name, referralCode: randomBytes(4).toString('hex').toUpperCase() }, select: { id: true, name: true, phone: true, status: true } });
  } catch (e) {
    // Two desks registering the same number at once: the unique (tenant, phone) index lets only one through.
    if (e instanceof Error && 'code' in e && (e as { code?: string }).code === 'P2002') throw conflict();
    throw e;
  }
  await audit({ action: 'customer.registered_at_counter', entityType: 'user', entityId: user.id, after: { phone: body.phone, name: body.name, via: 'new_booking' } });
  sendOk(res, deskView(user), undefined, 201);
});

/** Phone/name lookup for the booking desk (top 8). */
customersRouter.get('/customers-lookup', requirePermission('booking:manage'), async (req, res) => {
  const q = z.string().trim().min(2).max(40).parse(req.query.q);
  const digits = q.replace(/\D/g, '');
  const rows = await tenantDb().user.findMany({
    where: { staff: { is: null }, OR: [...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []), { name: { contains: q } }] },
    orderBy: { lastLoginAt: 'desc' },
    take: 8,
    select: { id: true, name: true, phone: true, status: true, walletBalance: true, loyaltyPoints: true, _count: { select: { bookings: true } } },
  });
  sendOk(res, rows.map(({ _count, ...r }) => ({ ...(plain(r) as object), bookingCount: _count.bookings })));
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

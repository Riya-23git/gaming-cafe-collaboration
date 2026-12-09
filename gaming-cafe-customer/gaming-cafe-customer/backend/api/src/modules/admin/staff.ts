import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { hhmmToMinute, minuteToHhmm, PERMISSIONS } from '@gcs/shared';
import { listQuery, staffCreateSchema, staffUpdateSchema } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { hashPassword, newPasswordSchema, usernameSchema } from '../../lib/password.js';
import { sendOk } from '../../http/response.js';
import { requireTenantId } from '../../tenancy/context.js';
import { assertOwned } from '../../tenancy/ownership.js';
import { assertWithinLimit } from '../../tenancy/plan.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { revokeAllUserSessions, revokeTenantSession } from '../auth/session.service.js';
import { idParam } from './crud.js';

/**
 * Staff management (owner: staff:manage). Guarantees: at least one active owner always remains,
 * nobody can lock themselves out, only owners can create or modify owners, and plan staff limits apply.
 */
export const staffRouter: Router = Router();

const validPerms = (list: string[]) => {
  const bad = list.filter((p) => !(PERMISSIONS as readonly string[]).includes(p));
  if (bad.length) throw new AppError('VALIDATION_FAILED', `Unknown permissions: ${bad.join(', ')}`, [{ path: 'permissions', message: 'Unknown permission' }]);
};

const include = { user: { select: { id: true, phone: true, name: true, lastLoginAt: true } }, staffBranches: { select: { branchId: true } } } as const;

async function serialize(staffId: string) {
  const s = await tenantDb().staff.findUniqueOrThrow({ where: { id: staffId }, include });
  const activeSessions = await tenantDb().userSession.count({ where: { staffId, revokedAt: null, expiresAt: { gt: new Date() } } });
  return {
    id: s.id,
    userId: s.userId,
    name: s.user.name,
    phone: s.user.phone,
    role: s.role,
    employeeCode: s.employeeCode,
    salary: s.salary?.toFixed(2) ?? null,
    joiningDate: s.joiningDate?.toISOString().slice(0, 10) ?? null,
    shiftStartTime: minuteToHhmm(s.shiftStartMinute),
    recoveryEmail: s.recoveryEmail,
    allBranches: s.allBranches,
    branchIds: s.staffBranches.map((b) => b.branchId),
    permissions: s.permissions,
    isActive: s.isActive,
    totpEnabled: Boolean(s.totpEnabledAt),
    username: s.username,
    hasPassword: Boolean(s.passwordHash),
    lastLoginAt: s.user.lastLoginAt?.toISOString() ?? null,
    activeSessions,
    createdAt: s.createdAt.toISOString(),
  };
}

staffRouter.get('/staff', requirePermission('staff:manage'), async (req, res) => {
  const q = listQuery.parse(req.query);
  const where = {
    ...(q.includeInactive ? {} : { isActive: true }),
    ...(q.q ? { user: { OR: [{ name: { contains: q.q } }, { phone: { contains: q.q } }] } } : {}),
  };
  const rows = await tenantDb().staff.findMany({ where, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }], select: { id: true } });
  sendOk(res, await Promise.all(rows.map((r) => serialize(r.id))));
});

staffRouter.post('/staff', requirePermission('staff:manage'), async (req, res) => {
  const body = staffCreateSchema.parse(req.body);
  const me = currentStaff();
  if (body.role === 'OWNER' && me.role !== 'OWNER') throw new AppError('FORBIDDEN', 'Only an owner can add another owner');
  validPerms([...body.permissions.grant, ...body.permissions.revoke]);
  const db = tenantDb();
  await assertOwned(db, 'branch', body.allBranches ? [] : body.branchIds);
  if (!body.allBranches && body.branchIds.length === 0) throw new AppError('VALIDATION_FAILED', 'Choose at least one branch', [{ path: 'branchIds', message: 'Required' }]);
  assertWithinLimit('maxStaff', await db.staff.count({ where: { isActive: true } }));
  const tenantId = requireTenantId();

  const staffId = await db.$transaction(async (tx) => {
    // A customer may become staff: reuse the existing identity for this phone.
    const user =
      (await tx.user.findFirst({ where: { phone: body.phone } })) ??
      (await tx.user.create({ data: { tenantId, phone: body.phone, name: body.name, referralCode: randomBytes(4).toString('hex').toUpperCase() } }));
    if (await tx.staff.findFirst({ where: { userId: user.id } })) throw new AppError('CONFLICT', 'This number already has a staff account');
    if (!user.name) await tx.user.update({ where: { id: user.id }, data: { name: body.name } });
    const staff = await tx.staff.create({
      data: {
        tenantId, userId: user.id, role: body.role, employeeCode: body.employeeCode, recoveryEmail: body.recoveryEmail ?? null, allBranches: body.allBranches, permissions: body.permissions,
        salary: body.salary ?? null, joiningDate: body.joiningDate ? new Date(`${body.joiningDate}T00:00:00Z`) : null, shiftStartMinute: hhmmToMinute(body.shiftStartTime ?? null),
      },
    });
    if (!body.allBranches) await tx.staffBranch.createMany({ data: body.branchIds.map((branchId) => ({ tenantId, staffId: staff.id, branchId })) });
    return staff.id;
  });
  const out = await serialize(staffId);
  await audit({ action: 'staff.created', entityType: 'staff', entityId: staffId, after: out });
  sendOk(res, out, undefined, 201);
});

staffRouter.put('/staff/:id', requirePermission('staff:manage'), async (req, res) => {
  const id = idParam(req);
  const body = staffUpdateSchema.parse(req.body);
  const me = currentStaff();
  const db = tenantDb();
  const target = await db.staff.findFirst({ where: { id } });
  if (!target) throw new AppError('NOT_FOUND', 'Staff not found');
  if ((target.role === 'OWNER' || body.role === 'OWNER') && me.role !== 'OWNER') throw new AppError('FORBIDDEN', 'Only an owner can change an owner');
  if (target.id === me.staffId && (body.isActive === false || (body.role && body.role !== target.role))) {
    throw new AppError('CONFLICT', 'You cannot deactivate yourself or change your own role');
  }
  const losingOwner = target.role === 'OWNER' && target.isActive && (body.isActive === false || (body.role && body.role !== 'OWNER'));
  if (losingOwner && (await db.staff.count({ where: { role: 'OWNER', isActive: true } })) <= 1) {
    throw new AppError('CONFLICT', 'The cafe must keep at least one active owner');
  }
  if (body.permissions) validPerms([...body.permissions.grant, ...body.permissions.revoke]);
  if (body.isActive === true && !target.isActive) assertWithinLimit('maxStaff', await db.staff.count({ where: { isActive: true } }));
  if (body.branchIds) await assertOwned(db, 'branch', body.branchIds);
  const before = await serialize(id);
  const tenantId = requireTenantId();

  await db.$transaction(async (tx) => {
    await tx.staff.update({
      where: { id },
      data: {
        ...(body.role ? { role: body.role } : {}),
        ...(body.employeeCode !== undefined ? { employeeCode: body.employeeCode } : {}),
        ...(body.recoveryEmail !== undefined ? { recoveryEmail: body.recoveryEmail } : {}),
        ...(body.allBranches !== undefined ? { allBranches: body.allBranches } : {}),
        ...(body.permissions ? { permissions: body.permissions } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.salary !== undefined ? { salary: body.salary } : {}),
        ...(body.joiningDate !== undefined ? { joiningDate: body.joiningDate ? new Date(`${body.joiningDate}T00:00:00Z`) : null } : {}),
        ...(body.shiftStartTime !== undefined ? { shiftStartMinute: hhmmToMinute(body.shiftStartTime) } : {}),
      },
    });
    if (body.name) await tx.user.update({ where: { id: target.userId }, data: { name: body.name } });
    if (body.branchIds || body.allBranches) {
      await tx.staffBranch.deleteMany({ where: { staffId: id } });
      if (!body.allBranches && body.branchIds?.length) await tx.staffBranch.createMany({ data: body.branchIds.map((branchId) => ({ tenantId, staffId: id, branchId })) });
    }
  });
  if (body.isActive === false) await revokeAllUserSessions(target.userId, 'staff_deactivated', 'STAFF');
  const after = await serialize(id);
  await audit({ action: 'staff.updated', entityType: 'staff', entityId: id, before, after });
  sendOk(res, after);
});

/**
 * Set a staff member's admin-panel sign-in: username and/or a new password. Owner-level (staff:manage); only an owner
 * can set an owner's credentials. A new password signs the member out everywhere else. The hash never leaves the API.
 */
const credentialsSchema = z
  .object({ username: usernameSchema.optional(), password: newPasswordSchema.optional() })
  .refine((v) => v.username !== undefined || v.password !== undefined, { message: 'Enter a username or a new password' });

staffRouter.put('/staff/:id/credentials', requirePermission('staff:manage'), async (req, res) => {
  const id = idParam(req);
  const body = credentialsSchema.parse(req.body);
  const me = currentStaff();
  const db = tenantDb();
  const target = await db.staff.findFirst({ where: { id } });
  if (!target) throw new AppError('NOT_FOUND', 'Staff not found');
  if (target.role === 'OWNER' && me.role !== 'OWNER') throw new AppError('FORBIDDEN', 'Only an owner can change an owner’s sign-in');
  if (body.username && body.username !== target.username && (await db.staff.findFirst({ where: { username: body.username, NOT: { id } }, select: { id: true } }))) {
    throw new AppError('CONFLICT', 'This username is already taken', [{ path: 'username', message: 'Already taken' }]);
  }
  if (body.password && !(body.username ?? target.username)) throw new AppError('VALIDATION_FAILED', 'Set a username first', [{ path: 'username', message: 'Required' }]);
  await db.staff.update({
    where: { id },
    data: {
      ...(body.username ? { username: body.username } : {}),
      ...(body.password ? { passwordHash: await hashPassword(body.password), passwordChangedAt: new Date() } : {}),
    },
  });
  if (body.password) {
    // Signed-in sessions of that member end, except the owner's own current one when they change their own password.
    const sessions = await db.userSession.findMany({ where: { staffId: id, revokedAt: null, ...(id === me.staffId ? { NOT: { id: me.sessionId } } : {}) }, select: { id: true } });
    for (const s of sessions) await revokeTenantSession(s.id, 'password_reset');
  }
  await audit({ action: 'staff.credentials_set', entityType: 'staff', entityId: id, after: { username: body.username ?? target.username, passwordChanged: Boolean(body.password) } });
  sendOk(res, await serialize(id));
});

staffRouter.post('/staff/:id/revoke-sessions', requirePermission('staff:manage'), async (req, res) => {
  const id = idParam(req);
  const db = tenantDb();
  const target = await db.staff.findFirst({ where: { id } });
  if (!target) throw new AppError('NOT_FOUND', 'Staff not found');
  const sessions = await db.userSession.findMany({ where: { staffId: id, revokedAt: null }, select: { id: true } });
  for (const s of sessions) await revokeTenantSession(s.id, 'revoked_by_owner');
  await audit({ action: 'staff.sessions_revoked', entityType: 'staff', entityId: id, after: { count: sessions.length } });
  sendOk(res, { revoked: sessions.length });
});

/** One member's recent work: activity log entries, payments collected and attendance (last 30 days). */
staffRouter.get('/staff/:id/activity', requirePermission('staff:manage'), async (req, res) => {
  const id = idParam(req);
  const db = tenantDb();
  if (!(await db.staff.findFirst({ where: { id }, select: { id: true } }))) throw new AppError('NOT_FOUND', 'Staff not found');
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [actions, payments, attendance, refunds] = await Promise.all([
    db.auditLog.findMany({ where: { actorType: 'STAFF', actorId: id }, orderBy: { createdAt: 'desc' }, take: 40, select: { id: true, action: true, entityType: true, entityId: true, createdAt: true } }),
    db.payment.findMany({ where: { receivedById: id, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] }, capturedAt: { gte: since } }, orderBy: { capturedAt: 'desc' }, select: { id: true, method: true, amount: true, capturedAt: true, booking: { select: { id: true, bookingNumber: true } }, order: { select: { orderNumber: true } } } }),
    db.staffAttendance.findMany({ where: { staffId: id, date: { gte: new Date(since.toISOString().slice(0, 10) + 'T00:00:00Z') } }, orderBy: { date: 'desc' }, select: { date: true, status: true, clockInAt: true, clockOutAt: true, lateMinutes: true } }),
    db.refund.count({ where: { initiatedById: id, createdAt: { gte: since } } }),
  ]);
  const byMethod: Record<string, { count: number; amount: number }> = {};
  for (const p of payments) {
    byMethod[p.method] ??= { count: 0, amount: 0 };
    byMethod[p.method]!.count += 1;
    byMethod[p.method]!.amount = Math.round((byMethod[p.method]!.amount + Number(p.amount.toFixed(2))) * 100) / 100;
  }
  sendOk(res, {
    actions,
    collections: {
      count: payments.length,
      amount: payments.reduce((s, p) => Math.round((s + Number(p.amount.toFixed(2))) * 100) / 100, 0).toFixed(2),
      byMethod: Object.entries(byMethod).map(([method, v]) => ({ method, count: v.count, amount: v.amount.toFixed(2) })),
      recent: payments.slice(0, 15).map((p) => ({ id: p.id, method: p.method, amount: p.amount.toFixed(2), capturedAt: p.capturedAt, bookingId: p.booking?.id ?? null, reference: p.booking?.bookingNumber ?? p.order?.orderNumber ?? null })),
    },
    refundsInitiated: refunds,
    attendance: attendance.map((a) => ({ date: a.date.toISOString().slice(0, 10), status: a.status, clockInAt: a.clockInAt, clockOutAt: a.clockOutAt, lateMinutes: a.lateMinutes, workedMinutes: a.clockInAt && a.clockOutAt ? Math.max(0, Math.floor((a.clockOutAt.getTime() - a.clockInAt.getTime()) / 60_000)) : 0 })),
  });
});

/** Lightweight staff list for filters (names only), available to anyone who can see finance or the activity log. */
staffRouter.get('/staff-directory', async (_req, res) => {
  const p = currentStaff().permissions;
  if (!p.includes('finance:view') && !p.includes('audit:view') && !p.includes('staff:manage') && !p.includes('attendance:manage')) throw new AppError('FORBIDDEN', 'Not allowed');
  const rows = await tenantDb().staff.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, role: true, isActive: true, shiftStartMinute: true, allBranches: true, staffBranches: { select: { branchId: true } }, user: { select: { name: true } } } });
  sendOk(res, rows.map((s) => ({ id: s.id, name: s.user.name, role: s.role, isActive: s.isActive, shiftStartTime: minuteToHhmm(s.shiftStartMinute), allBranches: s.allBranches, branchIds: s.staffBranches.map((b) => b.branchId) })));
});

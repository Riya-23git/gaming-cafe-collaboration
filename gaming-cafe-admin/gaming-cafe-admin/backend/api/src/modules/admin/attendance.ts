import ExcelJS from 'exceljs';
import { Router } from 'express';
import { addDaysIso, hhmmToMinute, lateMinutes, localIsoDate, minuteToHhmm, workedMinutes, zonedParts, zonedTimeToUtc } from '@gcs/shared';
import { attendanceCheckInSchema, attendanceManualSchema, attendanceQuerySchema } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { accessibleBranchIds, assertBranchAccess, db, resolveBranch } from '../ops/common.js';

/**
 * Staff attendance. Every member checks themselves in and out (attendance:self); lateness is fixed at check-in from
 * the member's usual shift start and the cafe's grace period. Managers (attendance:manage, or staff:manage as
 * before) see everyone, record absences / leave and correct times; every change is audited.
 * Dates are the cafe's local calendar days.
 */
export const attendanceRouter: Router = Router();

const canManage = () => {
  const p = currentStaff().permissions;
  return p.includes('attendance:manage') || p.includes('staff:manage');
};
const requireManage = (_req: unknown, _res: unknown, next: (e?: unknown) => void) => next(canManage() ? undefined : new AppError('FORBIDDEN', 'You do not have permission to manage attendance'));
const dateOnly = (iso: string) => new Date(`${iso}T00:00:00Z`);
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

type Row = Prisma.StaffAttendanceGetPayload<{ include: { staff: { select: { role: true; shiftStartMinute: true; user: { select: { name: true } } } }; branch: { select: { name: true } } } }>;

function view(a: Row, markedBy?: string | null) {
  const tz = requireTenant().timezone;
  const local = (d: Date | null) => (d ? minuteToHhmm(zonedParts(d, tz).minuteOfDay) : null);
  return {
    id: a.id,
    date: a.date.toISOString().slice(0, 10),
    status: a.status,
    staffId: a.staffId,
    staff: a.staff.user.name,
    role: a.staff.role,
    branchId: a.branchId,
    branch: a.branch.name,
    clockInAt: a.clockInAt,
    clockOutAt: a.clockOutAt,
    clockIn: local(a.clockInAt),
    clockOut: local(a.clockOutAt),
    shiftStart: minuteToHhmm(a.staff.shiftStartMinute),
    lateMinutes: a.lateMinutes,
    workedMinutes: workedMinutes(a.clockInAt, a.clockOutAt),
    notes: a.notes,
    markedBy: markedBy ?? null,
    manual: Boolean(a.markedById),
  };
}
const include = { staff: { select: { role: true, shiftStartMinute: true, user: { select: { name: true } } } }, branch: { select: { name: true } } } as const;

/* ------------------------------------------------------------------ self service ----------------------------------- */

attendanceRouter.get('/attendance/me', requirePermission('attendance:self'), async (_req, res) => {
  const me = currentStaff();
  const tz = requireTenant().timezone;
  const today = localIsoDate(new Date(), tz);
  const rows = await db().staffAttendance.findMany({ where: { staffId: me.staffId, date: { gte: dateOnly(addDaysIso(today, -13)), lte: dateOnly(today) } }, include, orderBy: { date: 'desc' } });
  const todayRow = rows.find((r) => r.date.toISOString().slice(0, 10) === today);
  sendOk(res, {
    today,
    graceMinutes: requireTenant().operations.attendanceGraceMinutes,
    current: todayRow ? view(todayRow) : null,
    checkedIn: Boolean(todayRow?.clockInAt && !todayRow.clockOutAt),
    history: rows.map((r) => view(r)),
  });
});

attendanceRouter.post('/attendance/me/check-in', requirePermission('attendance:self'), async (req, res) => {
  const body = attendanceCheckInSchema.parse(req.body ?? {});
  const me = currentStaff();
  const tz = requireTenant().timezone;
  const now = new Date();
  const today = localIsoDate(now, tz);
  const branchId = await resolveBranch(body.branchId);
  const staff = await db().staff.findFirstOrThrow({ where: { id: me.staffId }, select: { shiftStartMinute: true } });
  const late = lateMinutes(zonedParts(now, tz).minuteOfDay, staff.shiftStartMinute, requireTenant().operations.attendanceGraceMinutes);
  const existing = await db().staffAttendance.findFirst({ where: { staffId: me.staffId, date: dateOnly(today) } });
  if (existing?.clockInAt) throw new AppError('CONFLICT', existing.clockOutAt ? 'You already checked out today. Ask a manager to correct it.' : 'You are already checked in');
  let row;
  try {
    row = existing
      ? await db().staffAttendance.update({ where: { id: existing.id }, data: { status: 'PRESENT', clockInAt: now, lateMinutes: late, branchId, notes: body.notes ?? existing.notes } })
      : await db().staffAttendance.create({ data: { tenantId: requireTenantId(), staffId: me.staffId, branchId, date: dateOnly(today), status: 'PRESENT', clockInAt: now, lateMinutes: late, notes: body.notes ?? null } });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', 'You are already checked in');
    throw e;
  }
  await audit({ action: 'attendance.check_in', entityType: 'staff_attendance', entityId: row.id, after: { date: today, at: now.toISOString(), lateMinutes: late, branchId } });
  sendOk(res, view(await db().staffAttendance.findFirstOrThrow({ where: { id: row.id }, include })), undefined, 201);
});

attendanceRouter.post('/attendance/me/check-out', requirePermission('attendance:self'), async (req, res) => {
  const body = attendanceCheckInSchema.parse(req.body ?? {});
  const me = currentStaff();
  const now = new Date();
  // The open check-in may be from yesterday (night shift past midnight).
  const open = await db().staffAttendance.findFirst({ where: { staffId: me.staffId, clockInAt: { not: null }, clockOutAt: null, date: { gte: dateOnly(addDaysIso(localIsoDate(now, requireTenant().timezone), -1)) } }, orderBy: { date: 'desc' } });
  if (!open) throw new AppError('CONFLICT', 'You are not checked in');
  const moved = await db().staffAttendance.updateMany({ where: { id: open.id, clockOutAt: null }, data: { clockOutAt: now, ...(body.notes ? { notes: body.notes } : {}) } });
  if (!moved.count) throw new AppError('CONFLICT', 'You already checked out');
  await audit({ action: 'attendance.check_out', entityType: 'staff_attendance', entityId: open.id, after: { at: now.toISOString(), workedMinutes: workedMinutes(open.clockInAt, now) } });
  sendOk(res, view(await db().staffAttendance.findFirstOrThrow({ where: { id: open.id }, include })));
});

/* ------------------------------------------------------------------ managers --------------------------------------- */

async function report(q: { from: string; to: string; branchId?: string | undefined; staffId?: string | undefined }) {
  if (q.to < q.from || Date.parse(q.to) - Date.parse(q.from) > 92 * 86_400_000) throw new AppError('VALIDATION_FAILED', 'Choose a range of up to 3 months');
  const ids = await accessibleBranchIds();
  if (q.branchId && !ids.includes(q.branchId)) throw new AppError('NOT_FOUND', 'Branch not found');
  const rows = await db().staffAttendance.findMany({
    where: { date: { gte: dateOnly(q.from), lte: dateOnly(q.to) }, branchId: q.branchId ?? { in: ids }, ...(q.staffId ? { staffId: q.staffId } : {}) },
    orderBy: [{ date: 'desc' }, { clockInAt: 'asc' }],
    include,
  });
  const markers = [...new Set(rows.map((r) => r.markedById).filter((x): x is string => Boolean(x)))];
  const names = markers.length ? await db().staff.findMany({ where: { id: { in: markers } }, select: { id: true, user: { select: { name: true } } } }) : [];
  const list = rows.map((r) => view(r, names.find((n) => n.id === r.markedById)?.user.name));
  const members = await db().staff.findMany({ where: { isActive: true, ...(q.staffId ? { id: q.staffId } : {}) }, select: { id: true, role: true, shiftStartMinute: true, user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } });
  const summary = members.map((m) => {
    const mine = list.filter((r) => r.staffId === m.id);
    return {
      staffId: m.id,
      name: m.user.name,
      role: m.role,
      shiftStart: minuteToHhmm(m.shiftStartMinute),
      present: mine.filter((r) => r.status === 'PRESENT').length,
      halfDays: mine.filter((r) => r.status === 'HALF_DAY').length,
      absent: mine.filter((r) => r.status === 'ABSENT').length,
      leave: mine.filter((r) => r.status === 'LEAVE').length,
      lateDays: mine.filter((r) => r.lateMinutes > 0).length,
      lateMinutes: mine.reduce((s, r) => s + r.lateMinutes, 0),
      workedMinutes: mine.reduce((s, r) => s + r.workedMinutes, 0),
    };
  });
  const today = localIsoDate(new Date(), requireTenant().timezone);
  const todayRows = list.filter((r) => r.date === today);
  return {
    from: q.from,
    to: q.to,
    rows: list,
    summary,
    today: {
      date: today,
      checkedIn: todayRows.filter((r) => r.clockIn && !r.clockOut).length,
      checkedOut: todayRows.filter((r) => r.clockOut).length,
      late: todayRows.filter((r) => r.lateMinutes > 0).length,
      absent: todayRows.filter((r) => r.status === 'ABSENT' || r.status === 'LEAVE').length,
      notMarked: members.filter((m) => !todayRows.some((r) => r.staffId === m.id)).map((m) => ({ staffId: m.id, name: m.user.name })),
    },
  };
}

attendanceRouter.get('/attendance', requirePermission('attendance:self'), requireManage, async (req, res) => {
  const q = attendanceQuerySchema.parse(req.query);
  const r = await report(q);
  if (q.format === 'json') {
    sendOk(res, r);
    return;
  }
  if (!currentStaff().permissions.includes('report:export')) throw new AppError('FORBIDDEN', 'You cannot export reports');
  await audit({ action: 'report.exported', entityType: 'report', after: { report: 'attendance', from: q.from, to: q.to, format: q.format } });
  const head = ['Date', 'Staff', 'Role', 'Branch', 'Status', 'Check-in', 'Check-out', 'Worked (min)', 'Late (min)', 'Notes', 'Recorded by'];
  const data = r.rows.map((x) => [x.date, x.staff ?? '', x.role, x.branch, x.status, x.clockIn ?? '', x.clockOut ?? '', x.workedMinutes, x.lateMinutes, x.notes ?? '', x.markedBy ?? (x.manual ? 'Manager' : 'Self')]);
  const file = `attendance-${q.from}-to-${q.to}`;
  if (q.format === 'csv') {
    const esc = (v: unknown) => {
      const s = String(v);
      return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s;
    };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.csv"`);
    res.send(`﻿${[head, ...data].map((l) => l.map(esc).join(',')).join('\r\n')}`);
    return;
  }
  const wb = new ExcelJS.Workbook();
  wb.creator = requireTenant().name;
  const ws = wb.addWorksheet('Attendance');
  ws.addRow([`Attendance · ${q.from} to ${q.to}`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  ws.addRow(head).font = { bold: true };
  for (const d of data) ws.addRow(d);
  const sum = wb.addWorksheet('Summary');
  sum.addRow(['Staff', 'Role', 'Present', 'Half days', 'Absent', 'Leave', 'Late days', 'Late (min)', 'Worked (h)']).font = { bold: true };
  for (const s of r.summary) sum.addRow([s.name ?? '', s.role, s.present, s.halfDays, s.absent, s.leave, s.lateDays, s.lateMinutes, Math.round((s.workedMinutes / 60) * 10) / 10]);
  [ws, sum].forEach((w) => w.columns.forEach((c) => (c.width = 16)));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${file}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

/** Record or correct one member's day (absent, leave, half day, or present with times). */
attendanceRouter.put('/attendance', requirePermission('attendance:self'), requireManage, async (req, res) => {
  const body = attendanceManualSchema.parse(req.body);
  await assertBranchAccess(body.branchId);
  const staff = await db().staff.findFirst({ where: { id: body.staffId }, select: { id: true, shiftStartMinute: true } });
  if (!staff) throw new AppError('NOT_FOUND', 'Staff member not found');
  const tz = requireTenant().timezone;
  if (body.date > localIsoDate(new Date(), tz)) throw new AppError('VALIDATION_FAILED', 'Attendance cannot be recorded for a future date', [{ path: 'date', message: 'In the future' }]);
  const inMin = hhmmToMinute(body.clockIn ?? null);
  const outMin = hhmmToMinute(body.clockOut ?? null);
  const clockInAt = inMin === null ? null : zonedTimeToUtc(body.date, inMin, tz);
  const clockOutAt = outMin === null ? null : zonedTimeToUtc(body.date, outMin, tz);
  const late = inMin === null ? 0 : lateMinutes(inMin, staff.shiftStartMinute, requireTenant().operations.attendanceGraceMinutes);
  const date = dateOnly(body.date);
  const existing = await db().staffAttendance.findFirst({ where: { staffId: body.staffId, date } });
  const data = { status: body.status, branchId: body.branchId, notes: body.notes ?? null, clockInAt, clockOutAt, lateMinutes: late, markedById: currentStaff().staffId };
  const row = existing ? await db().staffAttendance.update({ where: { id: existing.id }, data }) : await db().staffAttendance.create({ data: { tenantId: requireTenantId(), staffId: body.staffId, date, ...data } });
  await audit({
    action: existing ? 'attendance.corrected' : 'attendance.saved',
    entityType: 'staff_attendance',
    entityId: row.id,
    before: existing ? { status: existing.status, clockInAt: existing.clockInAt, clockOutAt: existing.clockOutAt, notes: existing.notes } : null,
    after: { staffId: body.staffId, date: body.date, status: body.status, clockIn: body.clockIn ?? null, clockOut: body.clockOut ?? null, notes: body.notes ?? null },
  });
  sendOk(res, view(await db().staffAttendance.findFirstOrThrow({ where: { id: row.id }, include })));
});

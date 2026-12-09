import { addMoney, compareMoney, expectedDrawerCash, lateMinutes, localIsoDate, signedCash, subtractMoney, zonedParts, type CashTxnTypeName } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { emit } from '../../realtime/bus.js';
import { assertBranchAccess, db } from './common.js';

/**
 * Staff shifts and the cash drawer. A shift is one person's drawer at one branch: opened with a float, every cash
 * sale/refund/payout/deposit is a signed cash_transactions row, and closing compares the counted cash with the
 * expected amount (variance is stored, never hidden). UNIQUE(tenant, open_staff_id) allows one open shift per person.
 * Opening and closing also clock the person in and out for attendance.
 */

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const today = () => localIsoDate(new Date(), requireTenant().timezone);
const dateOnly = (iso: string) => new Date(`${iso}T00:00:00Z`);

export async function openShift(staffId: string, input: { branchId: string; openingCash: string; notes?: string }) {
  await assertBranchAccess(input.branchId);
  const now = new Date();
  try {
    const shift = await db().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const s = await tx.staffShift.create({ data: { tenantId, staffId, branchId: input.branchId, status: 'OPEN', openedAt: now, openingCash: input.openingCash, openStaffId: staffId, notes: input.notes ?? null } });
      await tx.cashTransaction.create({ data: { tenantId, branchId: input.branchId, shiftId: s.id, type: 'OPENING', amount: input.openingCash, reason: 'Opening float', createdById: staffId } });
      const date = dateOnly(today());
      const att = await tx.staffAttendance.findFirst({ where: { staffId, date } });
      // Opening a shift also checks the member in (lateness from their usual shift start and the cafe's grace period).
      const member = await tx.staff.findFirstOrThrow({ where: { id: staffId }, select: { shiftStartMinute: true } });
      const late = lateMinutes(zonedParts(now, requireTenant().timezone).minuteOfDay, member.shiftStartMinute, requireTenant().operations.attendanceGraceMinutes);
      if (!att) await tx.staffAttendance.create({ data: { tenantId, staffId, branchId: input.branchId, date, status: 'PRESENT', clockInAt: now, lateMinutes: late } });
      else if (!att.clockInAt) await tx.staffAttendance.update({ where: { id: att.id }, data: { clockInAt: now, status: 'PRESENT', lateMinutes: late } });
      return s;
    });
    await audit({ action: 'shift.opened', entityType: 'staff_shift', entityId: shift.id, after: { branchId: input.branchId, openingCash: input.openingCash } });
    emit({ type: 'shift', branchId: input.branchId, shiftId: shift.id, status: 'OPEN' });
    return shift.id;
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', 'You already have an open shift. Close it first.');
    throw e;
  }
}

/** Totals for one shift: payments it received by method, drawer movements and the expected cash. */
export async function shiftSummary(shiftId: string) {
  const s = await db().staffShift.findFirst({
    where: { id: shiftId },
    include: { staff: { select: { id: true, user: { select: { name: true } } } }, branch: { select: { id: true, name: true } }, cashTransactions: { orderBy: { createdAt: 'asc' } } },
  });
  if (!s) throw new AppError('NOT_FOUND', 'Shift not found');
  const payments = await db().payment.groupBy({ by: ['method'], where: { shiftId, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amount: true }, _count: { _all: true } });
  const txns = s.cashTransactions.map((t) => ({ type: t.type as CashTxnTypeName, amount: t.amount.toFixed(2) }));
  const sumOf = (type: CashTxnTypeName) => addMoney('0.00', ...txns.filter((t) => t.type === type).map((t) => t.amount));
  const expected = expectedDrawerCash(txns);
  return {
    id: s.id,
    status: s.status,
    branch: s.branch,
    staff: { id: s.staff.id, name: s.staff.user?.name ?? null },
    openedAt: s.openedAt,
    closedAt: s.closedAt,
    openingCash: s.openingCash.toFixed(2),
    cash: { sales: sumOf('SALE'), refunds: sumOf('REFUND'), payouts: sumOf('PAYOUT'), deposits: sumOf('DEPOSIT'), adjustments: sumOf('ADJUSTMENT') },
    expectedCash: s.status === 'CLOSED' && s.expectedClosingCash ? s.expectedClosingCash.toFixed(2) : expected,
    countedCash: s.actualClosingCash?.toFixed(2) ?? null,
    variance: s.variance?.toFixed(2) ?? null,
    byMethod: payments.map((p) => ({ method: p.method, count: p._count._all, amount: (p._sum.amount ?? new Prisma.Decimal(0)).toFixed(2) })),
    movements: s.cashTransactions.map((t) => ({ id: t.id, type: t.type, amount: t.amount.toFixed(2), reason: t.reason, paymentId: t.paymentId, createdAt: t.createdAt })),
    notes: s.notes,
  };
}

export async function myOpenShift(staffId: string) {
  const s = await db().staffShift.findFirst({ where: { staffId, status: 'OPEN' }, select: { id: true } });
  return s ? shiftSummary(s.id) : null;
}

/** Cash in (DEPOSIT, e.g. change from the bank) or cash out (PAYOUT, e.g. buying milk) during a shift. */
export async function cashMovement(staffId: string, input: { type: 'PAYOUT' | 'DEPOSIT'; amount: string; reason: string; expenseCategory?: string }) {
  const s = await db().staffShift.findFirst({ where: { staffId, status: 'OPEN' } });
  if (!s) throw new AppError('CONFLICT', 'Open your shift first');
  if (input.type === 'PAYOUT') {
    const sum = await shiftSummary(s.id);
    if (compareMoney(input.amount, sum.expectedCash) > 0) throw new AppError('VALIDATION_FAILED', `The drawer should only have ₹${sum.expectedCash}`, [{ path: 'amount', message: 'More than the drawer' }]);
  }
  const id = await db().$transaction(async (tx) => {
    const tenantId = requireTenantId();
    const t = await tx.cashTransaction.create({ data: { tenantId, branchId: s.branchId, shiftId: s.id, type: input.type, amount: signedCash(input.type, input.amount), reason: input.reason, createdById: staffId } });
    if (input.type === 'PAYOUT' && input.expenseCategory) {
      await tx.expense.create({ data: { tenantId, branchId: s.branchId, category: input.expenseCategory, amount: input.amount, description: input.reason, incurredOn: dateOnly(today()), paymentMethod: 'CASH', createdById: staffId } });
    }
    return t.id;
  });
  await audit({ action: `shift.cash_${input.type.toLowerCase()}`, entityType: 'staff_shift', entityId: s.id, after: { amount: input.amount, reason: input.reason, expense: input.expenseCategory ?? null } });
  return id;
}

/** Closes a shift with the counted cash. Variance = counted − expected (negative = short). */
export async function closeShift(shiftId: string, closedBy: string, input: { countedCash: string; notes?: string }) {
  const s = await db().staffShift.findFirst({ where: { id: shiftId } });
  if (!s) throw new AppError('NOT_FOUND', 'Shift not found');
  if (s.status !== 'OPEN') throw new AppError('CONFLICT', 'This shift is already closed');
  await assertBranchAccess(s.branchId);
  const now = new Date();
  const result = await db().$transaction(async (tx) => {
    const tenantId = requireTenantId();
    const txns = await tx.cashTransaction.findMany({ where: { shiftId }, select: { type: true, amount: true } });
    const expected = expectedDrawerCash(txns.map((t) => ({ type: t.type as CashTxnTypeName, amount: t.amount.toFixed(2) })));
    const variance = subtractMoney(input.countedCash, expected);
    const moved = await tx.staffShift.updateMany({
      where: { id: shiftId, status: 'OPEN' },
      data: { status: 'CLOSED', closedAt: now, openStaffId: null, expectedClosingCash: expected, actualClosingCash: input.countedCash, variance, closedById: closedBy, ...(input.notes ? { notes: [s.notes, input.notes].filter(Boolean).join('\n').slice(0, 1000) } : {}) },
    });
    if (!moved.count) throw new AppError('CONFLICT', 'This shift was just closed');
    await tx.cashTransaction.create({ data: { tenantId, branchId: s.branchId, shiftId, type: 'CLOSING', amount: input.countedCash, reason: `Counted at close (variance ${variance})`, createdById: closedBy } });
    const att = await tx.staffAttendance.findFirst({ where: { staffId: s.staffId, date: dateOnly(localIsoDate(s.openedAt, requireTenant().timezone)) } });
    if (att) await tx.staffAttendance.update({ where: { id: att.id }, data: { clockOutAt: now } });
    return { expected, variance };
  });
  await audit({ action: 'shift.closed', entityType: 'staff_shift', entityId: shiftId, after: { counted: input.countedCash, expected: result.expected, variance: result.variance, closedBy } });
  emit({ type: 'shift', branchId: s.branchId, shiftId, status: 'CLOSED' });
  return { shiftId, expectedCash: result.expected, countedCash: input.countedCash, variance: result.variance };
}

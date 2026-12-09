import { addDaysIso, addMoney, localIsoDate, subtractMoney, zonedDayRange } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant } from '../../tenancy/context.js';
import { db } from './common.js';

/**
 * Daily operations reports: the day close (Z report) and the GST summary. Every figure is summed from ledger rows
 * in the tenant's timezone; nothing is estimated. (Advanced analytics and exports come in Phase 7.)
 */

const PAID = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as Array<'CAPTURED' | 'PARTIALLY_REFUNDED' | 'REFUNDED'>;
const dec = (v: Prisma.Decimal | null | undefined) => (v ?? new Prisma.Decimal(0)).toFixed(2);

function paymentBranch(p: { booking: { branchId: string } | null; order: { branchId: string } | null }) {
  return p.booking?.branchId ?? p.order?.branchId ?? null;
}

/** Day close for one local date (optionally one branch). */
export async function dayClose(date: string, branchIds: string[], branchId?: string) {
  const tz = requireTenant().timezone;
  const { start, end } = zonedDayRange(date, tz);
  const branches = branchId ? [branchId] : branchIds;
  const [payments, refunds, invoices, sessions, orders, shifts, expenses, discounted] = await Promise.all([
    db().payment.findMany({
      where: { status: { in: PAID }, capturedAt: { gte: start, lt: end }, purpose: { not: 'WALLET_TOPUP' } },
      select: { method: true, amount: true, provider: true, booking: { select: { branchId: true } }, order: { select: { branchId: true } } },
    }),
    db().refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: start, lt: end } }, select: { amount: true, payment: { select: { method: true, booking: { select: { branchId: true } }, order: { select: { branchId: true } } } } } }),
    db().taxInvoice.findMany({ where: { issuedAt: { gte: start, lt: end }, branchId: { in: branches } }, select: { status: true, subtotal: true, cgst: true, sgst: true, igst: true, total: true } }),
    db().gameSession.findMany({ where: { branchId: { in: branches }, status: 'ENDED', endedAt: { gte: start, lt: end } }, select: { startedAt: true, endedAt: true, totalPausedSeconds: true, overtimeAmount: true, booking: { select: { source: true } } } }),
    db().orderItem.findMany({ where: { order: { branchId: { in: branches }, status: { not: 'CANCELLED' }, createdAt: { gte: start, lt: end } } }, select: { nameSnapshot: true, quantity: true, lineTotal: true } }),
    db().staffShift.findMany({ where: { branchId: { in: branches }, openedAt: { lt: end }, OR: [{ closedAt: null }, { closedAt: { gte: start } }] }, include: { staff: { select: { user: { select: { name: true } } } } }, orderBy: { openedAt: 'asc' } }),
    db().expense.findMany({ where: { branchId: { in: branches }, incurredOn: new Date(`${date}T00:00:00Z`) }, select: { category: true, amount: true } }),
    db().booking.findMany({ where: { branchId: { in: branches }, status: 'COMPLETED', completedAt: { gte: start, lt: end } }, select: { discountTotal: true, couponDiscount: true, loyaltyDiscount: true, membershipDiscount: true } }),
  ]);
  const inBranch = (b: string | null) => b !== null && branches.includes(b);
  const pay = payments.filter((p) => inBranch(paymentBranch(p)));
  const methods = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'WALLET', 'ONLINE'] as const;
  const byMethod = methods.map((m) => ({ method: m, count: pay.filter((p) => p.method === m).length, amount: addMoney('0.00', ...pay.filter((p) => p.method === m).map((p) => p.amount.toFixed(2))) }));
  const refundRows = refunds.filter((r) => inBranch(paymentBranch(r.payment)));
  const collected = addMoney('0.00', ...pay.map((p) => p.amount.toFixed(2)));
  const refunded = addMoney('0.00', ...refundRows.map((r) => r.amount.toFixed(2)));
  const issued = invoices.filter((i) => i.status === 'ISSUED');
  const playMinutes = sessions.reduce((n, s) => n + Math.max(0, Math.round((s.endedAt!.getTime() - s.startedAt.getTime()) / 60_000 - s.totalPausedSeconds / 60)), 0);
  const food = new Map<string, { quantity: number; amount: string }>();
  for (const it of orders) {
    const cur = food.get(it.nameSnapshot) ?? { quantity: 0, amount: '0.00' };
    food.set(it.nameSnapshot, { quantity: cur.quantity + it.quantity, amount: addMoney(cur.amount, it.lineTotal.toFixed(2)) });
  }
  const discountTotal = addMoney('0.00', ...discounted.map((b) => b.discountTotal.toFixed(2)));
  const promo = addMoney('0.00', ...discounted.map((b) => addMoney(b.couponDiscount.toFixed(2), b.loyaltyDiscount.toFixed(2), b.membershipDiscount.toFixed(2))));
  return {
    date,
    timezone: tz,
    branchId: branchId ?? null,
    payments: { collected, refunded, net: subtractMoney(collected, refunded), byMethod, refundsByMethod: methods.map((m) => ({ method: m, amount: addMoney('0.00', ...refundRows.filter((r) => r.payment.method === m).map((r) => r.amount.toFixed(2))) })) },
    invoices: {
      issued: issued.length,
      cancelled: invoices.length - issued.length,
      taxable: addMoney('0.00', ...issued.map((i) => i.subtotal.toFixed(2))),
      cgst: addMoney('0.00', ...issued.map((i) => i.cgst.toFixed(2))),
      sgst: addMoney('0.00', ...issued.map((i) => i.sgst.toFixed(2))),
      igst: addMoney('0.00', ...issued.map((i) => i.igst.toFixed(2))),
      total: addMoney('0.00', ...issued.map((i) => i.total.toFixed(2))),
    },
    sessions: { count: sessions.length, walkIns: sessions.filter((s) => s.booking.source === 'POS').length, playMinutes, overtime: addMoney('0.00', ...sessions.map((s) => s.overtimeAmount.toFixed(2))) },
    food: { items: [...food].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.quantity - a.quantity), total: addMoney('0.00', ...[...food.values()].map((v) => v.amount)) },
    discounts: { total: discountTotal, promotions: promo, manual: subtractMoney(discountTotal, promo) },
    expenses: { total: addMoney('0.00', ...expenses.map((e) => e.amount.toFixed(2))), items: expenses.map((e) => ({ category: e.category, amount: e.amount.toFixed(2) })) },
    shifts: shifts.map((s) => ({ id: s.id, staff: s.staff.user.name, status: s.status, openedAt: s.openedAt, closedAt: s.closedAt, openingCash: s.openingCash.toFixed(2), expectedCash: s.expectedClosingCash?.toFixed(2) ?? null, countedCash: s.actualClosingCash?.toFixed(2) ?? null, variance: s.variance?.toFixed(2) ?? null })),
  };
}

/** GST summary for a date range: per-rate totals and the invoice register (JSON or CSV). */
export async function gstReport(from: string, to: string, branchIds: string[]) {
  const tz = requireTenant().timezone;
  if (to < from) throw new AppError('VALIDATION_FAILED', 'The end date is before the start date');
  if (addDaysIso(from, 92) < to) throw new AppError('VALIDATION_FAILED', 'Choose at most 3 months');
  const start = zonedDayRange(from, tz).start;
  const end = zonedDayRange(to, tz).end;
  const invoices = await db().taxInvoice.findMany({ where: { issuedAt: { gte: start, lt: end }, branchId: { in: branchIds } }, orderBy: { issuedAt: 'asc' } });
  const rates = new Map<string, { taxable: string; cgst: string; sgst: string; igst: string }>();
  for (const inv of invoices.filter((i) => i.status === 'ISSUED')) {
    for (const r of (inv.lines as { byRate?: Array<{ ratePercent: string; taxable: string; cgst: string; sgst: string; igst: string }> }).byRate ?? []) {
      const cur = rates.get(r.ratePercent) ?? { taxable: '0.00', cgst: '0.00', sgst: '0.00', igst: '0.00' };
      rates.set(r.ratePercent, { taxable: addMoney(cur.taxable, r.taxable), cgst: addMoney(cur.cgst, r.cgst), sgst: addMoney(cur.sgst, r.sgst), igst: addMoney(cur.igst, r.igst) });
    }
  }
  return {
    from,
    to,
    byRate: [...rates].map(([ratePercent, v]) => ({ ratePercent, ...v })).sort((a, b) => Number(a.ratePercent) - Number(b.ratePercent)),
    totals: {
      invoices: invoices.filter((i) => i.status === 'ISSUED').length,
      cancelled: invoices.filter((i) => i.status === 'CANCELLED').length,
      taxable: addMoney('0.00', ...invoices.filter((i) => i.status === 'ISSUED').map((i) => i.subtotal.toFixed(2))),
      cgst: addMoney('0.00', ...invoices.filter((i) => i.status === 'ISSUED').map((i) => i.cgst.toFixed(2))),
      sgst: addMoney('0.00', ...invoices.filter((i) => i.status === 'ISSUED').map((i) => i.sgst.toFixed(2))),
      igst: addMoney('0.00', ...invoices.filter((i) => i.status === 'ISSUED').map((i) => i.igst.toFixed(2))),
      total: addMoney('0.00', ...invoices.filter((i) => i.status === 'ISSUED').map((i) => i.total.toFixed(2))),
    },
    invoices: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, date: localIsoDate(i.issuedAt, tz), status: i.status, buyerName: i.buyerName, buyerGstin: i.buyerGstin, placeOfSupply: i.placeOfSupply, taxable: dec(i.subtotal), cgst: dec(i.cgst), sgst: dec(i.sgst), igst: dec(i.igst), total: dec(i.total) })),
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formulas (CSV injection) and quote everything.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function gstCsv(r: Awaited<ReturnType<typeof gstReport>>): string {
  const head = ['Invoice number', 'Date', 'Status', 'Buyer', 'Buyer GSTIN', 'Place of supply', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Invoice total'];
  const rows = r.invoices.map((i) => [i.invoiceNumber, i.date, i.status, i.buyerName, i.buyerGstin, i.placeOfSupply, i.taxable, i.cgst, i.sgst, i.igst, i.total]);
  return [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

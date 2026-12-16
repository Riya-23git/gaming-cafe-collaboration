import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { Router } from 'express';
import { addDaysIso, addMoney, bookingMoney, bookingPaymentStatus, compareMoney, localIsoDate, subtractMoney, zonedDayRange } from '@gcs/shared';
import { reportRangeSchema } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireTenant } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { accessibleBranchIds, db } from '../ops/common.js';
import { paymentPurposeLabeller } from '../growth/memberships.js';

/**
 * Money reports built only from ledger rows (payments, refunds, bookings) in the cafe's timezone:
 * collections by day / month / method / staff / booking source, outstanding balances, refunds, booking revenue and
 * station utilisation. Wallet top-ups are not counted as collections (the money is counted when the wallet is
 * spent), the same rule as the day close. Payments that belong to no branch (memberships, tournaments) are only
 * included when no branch is selected.
 */
export const collectionsRouter: Router = Router();

const PAID = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as Array<'CAPTURED' | 'PARTIALLY_REFUNDED' | 'REFUNDED'>;
export const METHODS = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'WALLET', 'ONLINE'] as const;
const SOURCES = ['ONLINE', 'ADMIN', 'POS'] as const;
const LIVE = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'] as const;
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const sum = (xs: string[]) => addMoney('0.00', ...xs);

export interface Range {
  from: string;
  to: string;
  start: Date;
  end: Date;
  branchIds: string[];
  branchFilter: boolean;
}

export async function resolveRange(q: { from: string; to: string; branchId?: string | undefined }, maxDays = 366): Promise<Range> {
  if (q.to < q.from) throw new AppError('VALIDATION_FAILED', 'The end date is before the start date', [{ path: 'to', message: 'Before start' }]);
  if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > maxDays) throw new AppError('VALIDATION_FAILED', `Choose a range of up to ${maxDays} days`);
  const ids = await accessibleBranchIds();
  if (q.branchId && !ids.includes(q.branchId)) throw new AppError('NOT_FOUND', 'Branch not found');
  const tz = requireTenant().timezone;
  return { from: q.from, to: q.to, start: zonedDayRange(q.from, tz).start, end: zonedDayRange(q.to, tz).end, branchIds: q.branchId ? [q.branchId] : ids, branchFilter: Boolean(q.branchId) };
}

export function daysOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDaysIso(d, 1)) out.push(d);
  return out;
}

/** Captured payments in the range that belong to the selected branches (see module note). */
export async function paymentsIn(r: Range) {
  const rows = await db().payment.findMany({
    where: { status: { in: PAID }, capturedAt: { gte: r.start, lt: r.end }, purpose: { not: 'WALLET_TOPUP' } },
    orderBy: { capturedAt: 'asc' },
    select: {
      id: true, method: true, provider: true, purpose: true, amount: true, capturedAt: true, receivedById: true, metadata: true, providerPaymentId: true,
      booking: { select: { id: true, bookingNumber: true, branchId: true, source: true, customerName: true } },
      order: { select: { id: true, orderNumber: true, branchId: true } },
      user: { select: { name: true, phone: true } },
    },
  });
  return rows.filter((p) => {
    const b = p.booking?.branchId ?? p.order?.branchId ?? null;
    return b === null ? !r.branchFilter : r.branchIds.includes(b);
  });
}

export async function refundsIn(r: Range) {
  const rows = await db().refund.findMany({
    where: { status: { in: ['PROCESSED', 'PENDING'] }, createdAt: { lt: r.end }, OR: [{ processedAt: { gte: r.start, lt: r.end } }, { status: 'PENDING' }] },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, amount: true, status: true, reason: true, createdAt: true, processedAt: true, initiatedById: true,
      payment: { select: { method: true, booking: { select: { id: true, bookingNumber: true, branchId: true, customerName: true } }, order: { select: { branchId: true } } } },
    },
  });
  return rows.filter((x) => {
    const b = x.payment.booking?.branchId ?? x.payment.order?.branchId ?? null;
    return b === null ? !r.branchFilter : r.branchIds.includes(b);
  });
}

async function staffNames(ids: Array<string | null>) {
  const uniq = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const rows = uniq.length ? await db().staff.findMany({ where: { id: { in: uniq } }, select: { id: true, role: true, user: { select: { name: true } } } }) : [];
  return new Map(rows.map((s) => [s.id, { name: s.user.name ?? 'Staff', role: s.role }]));
}

function openMinutes(hours: unknown, weekday: number): number {
  const day = (hours as Record<string, Array<{ open: string; close: string }>> | null)?.[DAY_KEYS[weekday]!] ?? [];
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return day.reduce((n, iv) => n + Math.max(0, (toMin(iv.close) || 1440) - toMin(iv.open)), 0);
}

export async function collectionsReport(r: Range) {
  const tz = requireTenant().timezone;
  const [payments, refunds, bookings, outstandingRows, stations] = await Promise.all([
    paymentsIn(r),
    refundsIn(r),
    db().booking.findMany({
      where: { branchId: { in: r.branchIds }, startAt: { gte: r.start, lt: r.end } },
      select: { id: true, status: true, source: true, startAt: true, endAt: true, durationMinutes: true, stationId: true, subtotal: true, discountTotal: true, total: true, amountPaid: true, amountRefunded: true },
    }),
    db().booking.findMany({
      where: { branchId: { in: r.branchIds }, status: { in: [...LIVE] }, total: { gt: 0 }, startAt: { lt: r.end } },
      select: { id: true, bookingNumber: true, status: true, source: true, startAt: true, customerName: true, customerPhone: true, total: true, amountPaid: true, amountRefunded: true, station: { select: { name: true } } },
      orderBy: { startAt: 'asc' },
      take: 2000,
    }),
    db().station.findMany({ where: { branchId: { in: r.branchIds }, isActive: true }, select: { id: true, name: true, consoleType: true, branch: { select: { openingHours: true } } } }),
  ]);
  const purposeOf = await paymentPurposeLabeller(payments);
  const processed = refunds.filter((x) => x.status === 'PROCESSED' && x.processedAt && x.processedAt >= r.start);
  const names = await staffNames([...payments.map((p) => p.receivedById), ...refunds.map((x) => x.initiatedById)]);
  const amt = (p: { amount: { toFixed(n: number): string } }) => p.amount.toFixed(2);
  const gross = sum(payments.map(amt));
  const refunded = sum(processed.map(amt));

  const byMethod = METHODS.map((m) => {
    const ps = payments.filter((p) => p.method === m);
    const rs = processed.filter((x) => x.payment.method === m);
    return { method: m, count: ps.length, amount: sum(ps.map(amt)), refunded: sum(rs.map(amt)), net: subtractMoney(sum(ps.map(amt)), sum(rs.map(amt))) };
  });

  const day = (d: Date) => localIsoDate(d, tz);
  const daily = daysOf(r.from, r.to).map((date) => {
    const ps = payments.filter((p) => day(p.capturedAt!) === date);
    const rs = processed.filter((x) => day(x.processedAt!) === date);
    const collected = sum(ps.map(amt));
    return {
      date,
      ...Object.fromEntries(METHODS.map((m) => [m, sum(ps.filter((p) => p.method === m).map(amt))])),
      collected,
      refunded: sum(rs.map(amt)),
      net: subtractMoney(collected, sum(rs.map(amt))),
      transactions: ps.length,
      bookings: bookings.filter((b) => LIVE.includes(b.status as never) && day(b.startAt) === date).length,
    } as { date: string; collected: string; refunded: string; net: string; transactions: number; bookings: number } & Record<(typeof METHODS)[number], string>;
  });
  const months = [...new Set(daily.map((d) => d.date.slice(0, 7)))];
  const monthly = months.map((month) => {
    const ds = daily.filter((d) => d.date.startsWith(month));
    return { month, collected: sum(ds.map((d) => d.collected)), refunded: sum(ds.map((d) => d.refunded)), net: sum(ds.map((d) => d.net)), transactions: ds.reduce((n, d) => n + d.transactions, 0), bookings: ds.reduce((n, d) => n + d.bookings, 0) };
  });

  const collectors = [...new Set(payments.map((p) => p.receivedById ?? 'ONLINE'))];
  const byStaff = collectors
    .map((id) => {
      const ps = payments.filter((p) => (p.receivedById ?? 'ONLINE') === id);
      const who = id === 'ONLINE' ? null : names.get(id);
      return {
        staffId: id === 'ONLINE' ? null : id,
        name: id === 'ONLINE' ? 'Online (customer paid)' : (who?.name ?? 'Former staff'),
        role: who?.role ?? null,
        count: ps.length,
        amount: sum(ps.map(amt)),
        ...Object.fromEntries(METHODS.map((m) => [m, sum(ps.filter((p) => p.method === m).map(amt))])),
      };
    })
    .sort((a, b) => compareMoney(b.amount, a.amount));

  const live = bookings.filter((b) => LIVE.includes(b.status as never));
  const bySource = SOURCES.map((s) => {
    const bs = bookings.filter((b) => b.source === s);
    const lv = bs.filter((b) => LIVE.includes(b.status as never));
    return {
      source: s,
      bookings: bs.length,
      confirmed: lv.length,
      cancelled: bs.filter((b) => b.status === 'CANCELLED').length,
      noShow: bs.filter((b) => b.status === 'NO_SHOW').length,
      bookingValue: sum(lv.map((b) => b.total.toFixed(2))),
      collected: sum(payments.filter((p) => p.booking?.source === s).map(amt)),
    };
  });

  const bookingRevenue = {
    bookings: live.length,
    subtotal: sum(live.map((b) => b.subtotal.toFixed(2))),
    discounts: sum(live.map((b) => b.discountTotal.toFixed(2))),
    total: sum(live.map((b) => b.total.toFixed(2))),
    paid: sum(live.map((b) => bookingMoney(b).paid)),
    outstanding: sum(live.map((b) => bookingMoney(b).outstanding)),
    cancelled: bookings.filter((b) => b.status === 'CANCELLED').length,
    noShow: bookings.filter((b) => b.status === 'NO_SHOW').length,
    playedMinutes: live.reduce((n, b) => n + b.durationMinutes, 0),
  };

  const outstanding = outstandingRows
    .map((b) => ({ ...b, money: bookingMoney(b) }))
    .filter((b) => compareMoney(b.money.outstanding, '0.00') > 0)
    .map((b) => ({ id: b.id, bookingNumber: b.bookingNumber, status: b.status, source: b.source, startAt: b.startAt, customerName: b.customerName, customerPhone: b.customerPhone, station: b.station.name, total: b.money.total, paid: b.money.paid, outstanding: b.money.outstanding, paymentStatus: bookingPaymentStatus(b) }));

  // Station utilisation: booked (confirmed onwards) minutes over opening minutes across the range.
  const dayList = daysOf(r.from, r.to);
  const utilization = stations
    .map((s) => {
      const capacity = dayList.reduce((n, d) => n + openMinutes(s.branch.openingHours, new Date(`${d}T12:00:00Z`).getUTCDay()), 0);
      const booked = live.filter((b) => b.stationId === s.id).reduce((n, b) => n + b.durationMinutes, 0);
      const revenue = sum(live.filter((b) => b.stationId === s.id).map((b) => b.total.toFixed(2)));
      return { stationId: s.id, name: s.name, consoleType: s.consoleType, bookedMinutes: booked, openMinutes: capacity, percent: capacity ? Math.min(100, Math.round((booked / capacity) * 1000) / 10) : 0, bookings: live.filter((b) => b.stationId === s.id).length, revenue };
    })
    .sort((a, b) => b.percent - a.percent);

  return {
    from: r.from,
    to: r.to,
    timezone: tz,
    generatedAt: new Date().toISOString(),
    totals: { collected: gross, refunded, net: subtractMoney(gross, refunded), transactions: payments.length, pendingRefunds: sum(refunds.filter((x) => x.status === 'PENDING').map(amt)), outstanding: sum(outstanding.map((o) => o.outstanding)), outstandingCount: outstanding.length },
    byMethod,
    daily,
    monthly,
    byStaff,
    bySource,
    bookingRevenue,
    outstanding,
    refunds: refunds.map((x) => ({ id: x.id, amount: amt(x), status: x.status, reason: x.reason, method: x.payment.method, bookingNumber: x.payment.booking?.bookingNumber ?? null, bookingId: x.payment.booking?.id ?? null, customerName: x.payment.booking?.customerName ?? null, createdAt: x.createdAt, processedAt: x.processedAt, initiatedBy: x.initiatedById ? (names.get(x.initiatedById)?.name ?? null) : null })),
    transactions: payments.map((p) => ({
      id: p.id, capturedAt: p.capturedAt, method: p.method, provider: p.provider, purpose: purposeOf(p), amount: amt(p),
      reference: (p.metadata as { reference?: string } | null)?.reference ?? p.providerPaymentId ?? null,
      bookingNumber: p.booking?.bookingNumber ?? null, bookingId: p.booking?.id ?? null, orderNumber: p.order?.orderNumber ?? null,
      customer: p.booking?.customerName ?? p.user?.name ?? null, collectedBy: p.receivedById ? (names.get(p.receivedById)?.name ?? 'Former staff') : 'Online',
    })),
    utilization,
  };
}
export type CollectionsReport = Awaited<ReturnType<typeof collectionsReport>>;

/* ------------------------------------------------------------------ exports ---------------------------------------- */

const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', WALLET: 'Wallet', ONLINE: 'Online' };
const SOURCE_LABEL: Record<string, string> = { ONLINE: 'Online', ADMIN: 'Office', POS: 'Walk-in' };
const n = (v: string) => Number(v);
const fmtTime = (d: Date | null) => (d ? new Intl.DateTimeFormat('en-IN', { timeZone: requireTenant().timezone, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d) : '');

function sheets(r: CollectionsReport): Array<{ title: string; head: string[]; rows: Array<Array<string | number>> }> {
  return [
    {
      title: 'Summary',
      head: ['Measure', 'Value'],
      rows: [
        ['Collected', n(r.totals.collected)], ['Refunded', n(r.totals.refunded)], ['Net collection', n(r.totals.net)], ['Transactions', r.totals.transactions],
        ['Refunds pending', n(r.totals.pendingRefunds)], ['Outstanding (unpaid balances)', n(r.totals.outstanding)], ['Bookings with a balance', r.totals.outstandingCount],
        ['Booking value (confirmed onwards)', n(r.bookingRevenue.total)], ['Discounts given', n(r.bookingRevenue.discounts)], ['Cancelled bookings', r.bookingRevenue.cancelled], ['No-shows', r.bookingRevenue.noShow],
      ],
    },
    { title: 'By method', head: ['Method', 'Transactions', 'Collected', 'Refunded', 'Net'], rows: r.byMethod.map((m) => [METHOD_LABEL[m.method] ?? m.method, m.count, n(m.amount), n(m.refunded), n(m.net)]) },
    { title: 'Daily', head: ['Date', ...METHODS.map((m) => METHOD_LABEL[m]!), 'Collected', 'Refunded', 'Net', 'Transactions', 'Bookings'], rows: r.daily.map((d) => [d.date, ...METHODS.map((m) => n(d[m])), n(d.collected), n(d.refunded), n(d.net), d.transactions, d.bookings]) },
    { title: 'Monthly', head: ['Month', 'Collected', 'Refunded', 'Net', 'Transactions', 'Bookings'], rows: r.monthly.map((m) => [m.month, n(m.collected), n(m.refunded), n(m.net), m.transactions, m.bookings]) },
    { title: 'By staff', head: ['Collected by', 'Role', 'Transactions', 'Total', ...METHODS.map((m) => METHOD_LABEL[m]!)], rows: r.byStaff.map((s) => [s.name, s.role ?? '', s.count, n(s.amount), ...METHODS.map((m) => n((s as unknown as Record<string, string>)[m]!))]) },
    { title: 'By source', head: ['Source', 'Bookings', 'Confirmed+', 'Cancelled', 'No-show', 'Booking value', 'Collected'], rows: r.bySource.map((s) => [SOURCE_LABEL[s.source]!, s.bookings, s.confirmed, s.cancelled, s.noShow, n(s.bookingValue), n(s.collected)]) },
    { title: 'Outstanding', head: ['Booking', 'Slot', 'Customer', 'Phone', 'Station', 'Source', 'Total', 'Paid', 'Outstanding'], rows: r.outstanding.map((o) => [o.bookingNumber, fmtTime(o.startAt), o.customerName ?? '', o.customerPhone ?? '', o.station, SOURCE_LABEL[o.source]!, n(o.total), n(o.paid), n(o.outstanding)]) },
    { title: 'Refunds', head: ['Created', 'Processed', 'Booking', 'Customer', 'Method', 'Amount', 'Status', 'Reason', 'By'], rows: r.refunds.map((x) => [fmtTime(x.createdAt), fmtTime(x.processedAt), x.bookingNumber ?? '', x.customerName ?? '', METHOD_LABEL[x.method] ?? x.method, n(x.amount), x.status, x.reason, x.initiatedBy ?? '']) },
    { title: 'Transactions', head: ['Time', 'Method', 'Amount', 'Reference', 'Booking / order', 'Customer', 'Collected by'], rows: r.transactions.map((t) => [fmtTime(t.capturedAt), METHOD_LABEL[t.method] ?? t.method, n(t.amount), t.reference ?? '', t.bookingNumber ?? t.orderNumber ?? t.purpose.toLowerCase().replace('_', ' '), t.customer ?? '', t.collectedBy]) },
    { title: 'Station utilisation', head: ['Station', 'Type', 'Bookings', 'Booked (h)', 'Open (h)', 'Utilisation %', 'Booking value'], rows: r.utilization.map((u) => [u.name, u.consoleType, u.bookings, Math.round((u.bookedMinutes / 60) * 10) / 10, Math.round(u.openMinutes / 60), u.percent, n(u.revenue)]) },
  ];
}

export async function collectionsXlsx(r: CollectionsReport): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = requireTenant().name;
  wb.created = new Date();
  for (const s of sheets(r)) {
    const ws = wb.addWorksheet(s.title.slice(0, 31));
    ws.addRow([`${requireTenant().name} · ${s.title} · ${r.from} to ${r.to}`]).font = { bold: true, size: 13 };
    ws.addRow([]);
    const head = ws.addRow(s.head);
    head.font = { bold: true };
    head.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5E7B8' } }));
    for (const row of s.rows) ws.addRow(row);
    ws.columns.forEach((c, i) => (c.width = i === 0 ? 26 : 16));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const csvEsc = (v: unknown) => {
  const s = String(v);
  return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s;
};
export function collectionsCsv(r: CollectionsReport): string {
  const out: string[] = [];
  for (const s of sheets(r)) {
    out.push(csvEsc(s.title), s.head.map(csvEsc).join(','), ...s.rows.map((row) => row.map(csvEsc).join(',')), '');
  }
  return `﻿${out.join('\r\n')}`;
}

export function collectionsPdf(r: CollectionsReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, info: { Title: `Collections ${r.from} to ${r.to}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Helvetica-Bold').fontSize(15).text(`${requireTenant().name}: collections report`);
    doc.font('Helvetica').fontSize(9).fillColor('#555').text(`${r.from} to ${r.to} · generated ${fmtTime(new Date())} · amounts in INR`).fillColor('#000');
    const width = doc.page.width - 72;
    for (const s of sheets(r).filter((x) => x.title !== 'Transactions')) {
      if (doc.y > doc.page.height - 120) doc.addPage();
      doc.moveDown(0.8).font('Helvetica-Bold').fontSize(11).text(s.title, 36);
      const cols = s.head.length;
      const cw = width / cols;
      const line = (cells: Array<string | number>, bold: boolean) => {
        if (doc.y > doc.page.height - 50) doc.addPage();
        const y = doc.y + 2;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5);
        cells.forEach((c, i) => doc.text(typeof c === 'number' && !Number.isInteger(c) ? c.toFixed(2) : String(c), 36 + i * cw, y, { width: cw - 4, height: 11, ellipsis: true, lineBreak: false }));
        doc.y = y + 11;
      };
      line(s.head, true);
      for (const row of s.rows.slice(0, 400)) line(row, false);
      if (s.rows.length > 400) doc.font('Helvetica-Oblique').fontSize(7.5).text(`… ${s.rows.length - 400} more rows in the Excel export`, 36);
      if (!s.rows.length) doc.font('Helvetica-Oblique').fontSize(7.5).text('No rows', 36);
    }
    doc.end();
  });
}

collectionsRouter.get('/reports/collections', requirePermission('finance:view'), async (req, res) => {
  const q = reportRangeSchema.extend({ format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  const report = await collectionsReport(await resolveRange(q));
  if (q.format === 'json') {
    sendOk(res, report);
    return;
  }
  if (!currentStaff().permissions.includes('report:export')) throw new AppError('FORBIDDEN', 'You cannot export reports');
  await audit({ action: 'report.exported', entityType: 'report', after: { report: 'collections', from: q.from, to: q.to, format: q.format, branchId: q.branchId ?? null } });
  const file = `collections-${q.from}-to-${q.to}`;
  if (q.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.csv"`);
    res.send(collectionsCsv(report));
  } else if (q.format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.xlsx"`);
    res.send(await collectionsXlsx(report));
  } else {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.pdf"`);
    res.send(await collectionsPdf(report));
  }
});


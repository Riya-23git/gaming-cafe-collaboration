import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { addDaysIso, addMoney, localIsoDate, subtractMoney, zonedDayRange } from '@gcs/shared';
import type { ReportQuery } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { csvTable } from './csv.js';

/**
 * Advanced reports (spec §8.11). Every figure is summed from ledger rows in the cafe's timezone:
 *  - revenue = captured payments (gaming, food, memberships, tournament entries; wallet top-ups are excluded because
 *    the wallet is counted when it is spent) minus refunds processed in the period;
 *  - gaming hours and occupancy come from sessions that actually ran (paused time excluded);
 *  - comparison = the same metrics for the previous period of equal length, or the same dates last year.
 */

const db = () => tenantDb();
const PAID = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as Array<'CAPTURED' | 'PARTIALLY_REFUNDED' | 'REFUNDED'>;
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const MAX_DAYS = 366;
type Hours = Record<string, Array<{ open: string; close: string }>>;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const sum = (xs: string[]) => addMoney('0.00', ...xs);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

function bucket(date: string, groupBy: ReportQuery['groupBy']): string {
  if (groupBy === 'month') return date.slice(0, 7);
  if (groupBy === 'week') {
    const d = new Date(`${date}T00:00:00Z`);
    const monday = (d.getUTCDay() + 6) % 7;
    return addDaysIso(date, -monday);
  }
  return date;
}

export interface Kpis {
  collected: string;
  refunded: string;
  revenue: string;
  gamingRevenue: string;
  foodRevenue: string;
  membershipRevenue: string;
  tournamentRevenue: string;
  bookings: number;
  sessions: number;
  gamingHours: number;
  occupancyPercent: number;
  customers: number;
  newCustomers: number;
  returningCustomers: number;
  repeatRatePercent: number;
  avgSpendPerCustomer: string;
  discounts: string;
  expenses: string;
  netAfterExpenses: string;
  cashVariance: string;
  gst: string;
}

async function compute(from: string, to: string, branchIds: string[], allBranches: boolean, groupBy: ReportQuery['groupBy']) {
  const tz = requireTenant().timezone;
  const start = zonedDayRange(from, tz).start;
  const end = zonedDayRange(to, tz).end;
  const inBranch = (b: string | null | undefined) => (b ? branchIds.includes(b) : allBranches);

  const [payments, refunds, sessions, bookings, items, orders, expenses, shifts, invoices, stations, branches, firstVisits, memberships] = await Promise.all([
    db().payment.findMany({ where: { status: { in: PAID }, capturedAt: { gte: start, lt: end }, purpose: { not: 'WALLET_TOPUP' } }, select: { amount: true, method: true, purpose: true, capturedAt: true, userId: true, booking: { select: { branchId: true, stationId: true } }, order: { select: { branchId: true } } } }),
    db().refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: start, lt: end } }, select: { amount: true, processedAt: true, payment: { select: { method: true, purpose: true, booking: { select: { branchId: true } }, order: { select: { branchId: true } } } } } }),
    db().gameSession.findMany({ where: { status: 'ENDED', endedAt: { gte: start, lt: end }, branchId: { in: branchIds } }, select: { startedAt: true, endedAt: true, totalPausedSeconds: true, stationId: true, branchId: true, userId: true } }),
    db().booking.findMany({ where: { startAt: { gte: start, lt: end }, branchId: { in: branchIds }, status: { in: ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] } }, select: { status: true, source: true, userId: true, discountTotal: true, couponDiscount: true, loyaltyDiscount: true, membershipDiscount: true } }),
    db().orderItem.findMany({ where: { order: { status: { not: 'CANCELLED' }, createdAt: { gte: start, lt: end }, branchId: { in: branchIds } } }, select: { nameSnapshot: true, quantity: true, lineTotal: true } }),
    db().order.findMany({ where: { status: { not: 'CANCELLED' }, createdAt: { gte: start, lt: end }, branchId: { in: branchIds } }, select: { discount: true } }),
    db().expense.findMany({ where: { branchId: { in: branchIds }, incurredOn: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } }, select: { category: true, amount: true } }),
    db().staffShift.findMany({ where: { status: 'CLOSED', closedAt: { gte: start, lt: end }, branchId: { in: branchIds } }, select: { variance: true } }),
    db().taxInvoice.findMany({ where: { status: 'ISSUED', issuedAt: { gte: start, lt: end }, branchId: { in: branchIds } }, select: { cgst: true, sgst: true, igst: true } }),
    db().station.findMany({ where: { branchId: { in: branchIds } }, select: { id: true, name: true, consoleType: true, branchId: true, isActive: true, status: true } }),
    db().branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true, openingHours: true } }),
    db().booking.groupBy({ by: ['userId'], where: { status: 'COMPLETED', userId: { not: null } }, _min: { startAt: true } }),
    db().userMembership.findMany({ where: { createdAt: { gte: start, lt: end } }, select: { id: true } }),
  ]);

  const pay = payments.filter((p) => inBranch(p.booking?.branchId ?? p.order?.branchId ?? null));
  const ref = refunds.filter((r) => inBranch(r.payment.booking?.branchId ?? r.payment.order?.branchId ?? null));
  const collected = sum(pay.map((p) => p.amount.toFixed(2)));
  const refunded = sum(ref.map((r) => r.amount.toFixed(2)));
  const revenue = subtractMoney(collected, refunded);
  const byPurpose = (purpose: string) => subtractMoney(sum(pay.filter((p) => p.purpose === purpose).map((p) => p.amount.toFixed(2))), sum(ref.filter((r) => r.payment.purpose === purpose).map((r) => r.amount.toFixed(2))));
  const playMinutes = (s: (typeof sessions)[number]) => Math.max(0, Math.round((s.endedAt!.getTime() - s.startedAt.getTime()) / 60_000 - s.totalPausedSeconds / 60));
  const totalMinutes = sessions.reduce((n, s) => n + playMinutes(s), 0);

  // Capacity: every station in service × the branch's opening minutes on each day of the range.
  const days = Array.from({ length: daysBetween(from, to) }, (_, i) => addDaysIso(from, i));
  const openMinutes = (branchId: string, date: string) => {
    const b = branches.find((x) => x.id === branchId);
    const iv = (b?.openingHours as Hours | null)?.[DAY_KEYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!] ?? [];
    return iv.reduce((n, i) => n + Math.max(0, toMin(i.close) - toMin(i.open)), 0);
  };
  const live = stations.filter((s) => s.isActive);
  const capacity = live.reduce((n, s) => n + days.reduce((m, d) => m + openMinutes(s.branchId, d), 0), 0);

  // Retention: customers who played in the range; "new" = their first-ever completed visit falls in the range.
  const visits = new Map<string, number>();
  for (const b of bookings.filter((x) => x.status === 'COMPLETED' && x.userId)) visits.set(b.userId!, (visits.get(b.userId!) ?? 0) + 1);
  const firstVisit = new Map(firstVisits.map((f) => [f.userId!, f._min.startAt!]));
  const newCustomers = [...visits.keys()].filter((u) => {
    const f = firstVisit.get(u);
    return f && f >= start && f < end;
  }).length;
  const payingCustomers = new Set(pay.filter((p) => p.userId).map((p) => p.userId!)).size;

  const discountRows = bookings.map((b) => ({ coupon: b.couponDiscount.toFixed(2), loyalty: b.loyaltyDiscount.toFixed(2), membership: b.membershipDiscount.toFixed(2), total: b.discountTotal.toFixed(2) }));
  const discounts = {
    coupons: sum(discountRows.map((d) => d.coupon)),
    loyaltyPoints: sum(discountRows.map((d) => d.loyalty)),
    memberships: sum(discountRows.map((d) => d.membership)),
    counter: subtractMoney(sum(discountRows.map((d) => d.total)), sum(discountRows.flatMap((d) => [d.coupon, d.loyalty, d.membership]))),
    food: sum(orders.map((o) => o.discount.toFixed(2))),
  };
  const discountTotal = sum(Object.values(discounts));
  const expenseTotal = sum(expenses.map((e) => e.amount.toFixed(2)));

  const kpis: Kpis = {
    collected,
    refunded,
    revenue,
    gamingRevenue: byPurpose('BOOKING'),
    foodRevenue: byPurpose('ORDER'),
    membershipRevenue: byPurpose('MEMBERSHIP'),
    tournamentRevenue: byPurpose('TOURNAMENT'),
    bookings: bookings.length,
    sessions: sessions.length,
    gamingHours: Math.round((totalMinutes / 60) * 10) / 10,
    occupancyPercent: pct(totalMinutes, capacity),
    customers: visits.size,
    newCustomers,
    returningCustomers: visits.size - newCustomers,
    repeatRatePercent: pct([...visits.values()].filter((n) => n >= 2).length, visits.size),
    avgSpendPerCustomer: payingCustomers ? (Number(revenue) / payingCustomers).toFixed(2) : '0.00',
    discounts: discountTotal,
    expenses: expenseTotal,
    netAfterExpenses: subtractMoney(revenue, expenseTotal),
    cashVariance: sum(shifts.map((s) => s.variance?.toFixed(2) ?? '0.00')),
    gst: sum(invoices.map((i) => addMoney(i.cgst.toFixed(2), i.sgst.toFixed(2), i.igst.toFixed(2)))),
  };

  // Breakdowns.
  const series = new Map<string, { collected: string; refunded: string; gamingMinutes: number; sessions: number }>();
  const touch = (k: string) => series.get(k) ?? { collected: '0.00', refunded: '0.00', gamingMinutes: 0, sessions: 0 };
  for (const d of days) series.set(bucket(d, groupBy), touch(bucket(d, groupBy)));
  for (const p of pay) {
    const k = bucket(localIsoDate(p.capturedAt!, tz), groupBy);
    const v = touch(k);
    series.set(k, { ...v, collected: addMoney(v.collected, p.amount.toFixed(2)) });
  }
  for (const r of ref) {
    const k = bucket(localIsoDate(r.processedAt!, tz), groupBy);
    const v = touch(k);
    series.set(k, { ...v, refunded: addMoney(v.refunded, r.amount.toFixed(2)) });
  }
  for (const s of sessions) {
    const k = bucket(localIsoDate(s.endedAt!, tz), groupBy);
    const v = touch(k);
    series.set(k, { ...v, gamingMinutes: v.gamingMinutes + playMinutes(s), sessions: v.sessions + 1 });
  }

  const stationRevenue = new Map<string, string>();
  for (const p of pay.filter((x) => x.booking?.stationId)) stationRevenue.set(p.booking!.stationId, addMoney(stationRevenue.get(p.booking!.stationId) ?? '0.00', p.amount.toFixed(2)));
  const stationMinutes = new Map<string, number>();
  for (const s of sessions) stationMinutes.set(s.stationId, (stationMinutes.get(s.stationId) ?? 0) + playMinutes(s));
  const byStation = stations
    .map((s) => {
      const cap = s.isActive ? days.reduce((m, d) => m + openMinutes(s.branchId, d), 0) : 0;
      return { stationId: s.id, station: s.name, consoleType: s.consoleType, branchId: s.branchId, revenue: stationRevenue.get(s.id) ?? '0.00', gamingHours: Math.round(((stationMinutes.get(s.id) ?? 0) / 60) * 10) / 10, occupancyPercent: pct(stationMinutes.get(s.id) ?? 0, cap) };
    })
    .sort((a, b) => Number(b.revenue) - Number(a.revenue));
  const consoles = [...new Set(stations.map((s) => s.consoleType))];
  const byConsole = consoles.map((c) => {
    const rows = byStation.filter((s) => s.consoleType === c);
    return { consoleType: c, stations: rows.length, revenue: sum(rows.map((r) => r.revenue)), gamingHours: Math.round(rows.reduce((n, r) => n + r.gamingHours, 0) * 10) / 10 };
  });
  const byBranch = branches.map((b) => {
    const p = pay.filter((x) => (x.booking?.branchId ?? x.order?.branchId) === b.id);
    const r = ref.filter((x) => (x.payment.booking?.branchId ?? x.payment.order?.branchId) === b.id);
    const mins = sessions.filter((x) => x.branchId === b.id).reduce((n, x) => n + playMinutes(x), 0);
    const cap = live.filter((x) => x.branchId === b.id).length * days.reduce((m, d) => m + openMinutes(b.id, d), 0);
    return { branchId: b.id, branch: b.name, revenue: subtractMoney(sum(p.map((x) => x.amount.toFixed(2))), sum(r.map((x) => x.amount.toFixed(2)))), gamingHours: Math.round((mins / 60) * 10) / 10, occupancyPercent: pct(mins, cap) };
  });
  const methods = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'WALLET', 'ONLINE'];
  const byMethod = methods.map((m) => ({ method: m, count: pay.filter((p) => p.method === m).length, amount: sum(pay.filter((p) => p.method === m).map((p) => p.amount.toFixed(2))), refunded: sum(ref.filter((r) => r.payment.method === m).map((r) => r.amount.toFixed(2))) }));
  const food = new Map<string, { quantity: number; amount: string }>();
  for (const it of items) {
    const v = food.get(it.nameSnapshot) ?? { quantity: 0, amount: '0.00' };
    food.set(it.nameSnapshot, { quantity: v.quantity + it.quantity, amount: addMoney(v.amount, it.lineTotal.toFixed(2)) });
  }
  const expenseByCategory = new Map<string, string>();
  for (const e of expenses) expenseByCategory.set(e.category, addMoney(expenseByCategory.get(e.category) ?? '0.00', e.amount.toFixed(2)));

  return {
    kpis,
    series: [...series].sort(([a], [b]) => a.localeCompare(b)).map(([period, v]) => ({ period, collected: v.collected, refunded: v.refunded, revenue: subtractMoney(v.collected, v.refunded), gamingHours: Math.round((v.gamingMinutes / 60) * 10) / 10, sessions: v.sessions })),
    byBranch,
    byStation,
    byConsole,
    byMethod,
    food: [...food].map(([name, v]) => ({ name, ...v })).sort((a, b) => Number(b.amount) - Number(a.amount)),
    discounts,
    refundsByMethod: byMethod.map((m) => ({ method: m.method, amount: m.refunded })),
    expenses: [...expenseByCategory].map(([category, amount]) => ({ category, amount })).sort((a, b) => Number(b.amount) - Number(a.amount)),
    cash: { shiftsClosed: shifts.length, shortShifts: shifts.filter((s) => s.variance && Number(s.variance) < 0).length, variance: kpis.cashVariance },
    memberships: { revenue: kpis.membershipRevenue, sold: memberships.length },
    retention: { customers: kpis.customers, new: kpis.newCustomers, returning: kpis.returningCustomers, repeatRatePercent: kpis.repeatRatePercent },
  };
}

export type Analytics = Awaited<ReturnType<typeof compute>> & {
  from: string;
  to: string;
  groupBy: ReportQuery['groupBy'];
  compare: null | { from: string; to: string; kpis: Kpis; change: Record<keyof Kpis, number | null> };
};

export async function analytics(q: ReportQuery, branchIds: string[]): Promise<Analytics> {
  const days = daysBetween(q.from, q.to);
  if (days > MAX_DAYS) throw new AppError('VALIDATION_FAILED', 'Choose at most one year', [{ path: 'from', message: 'Too long' }]);
  const ids = q.branchId ? branchIds.filter((b) => b === q.branchId) : branchIds;
  if (q.branchId && !ids.length) throw new AppError('NOT_FOUND', 'Branch not found');
  const all = !q.branchId;
  const current = await compute(q.from, q.to, ids, all, q.groupBy);
  let compare: Analytics['compare'] = null;
  if (q.compare !== 'none') {
    const cf = q.compare === 'previous' ? addDaysIso(q.from, -days) : `${Number(q.from.slice(0, 4)) - 1}${q.from.slice(4)}`;
    const ct = q.compare === 'previous' ? addDaysIso(q.from, -1) : `${Number(q.to.slice(0, 4)) - 1}${q.to.slice(4)}`;
    const prev = (await compute(cf, ct.endsWith('02-29') ? addDaysIso(ct, -1) : ct, ids, all, q.groupBy)).kpis;
    const change = Object.fromEntries(
      (Object.keys(current.kpis) as Array<keyof Kpis>).map((k) => {
        const a = Number(current.kpis[k]);
        const b = Number(prev[k]);
        return [k, b === 0 ? (a === 0 ? 0 : null) : Math.round(((a - b) / Math.abs(b)) * 1000) / 10];
      }),
    ) as Record<keyof Kpis, number | null>;
    compare = { from: cf, to: ct, kpis: prev, change };
  }
  return { ...current, from: q.from, to: q.to, groupBy: q.groupBy, compare };
}

/* ------------------------------------------------------------------- exports ------------------------------------------ */

const KPI_LABEL: Record<keyof Kpis, string> = {
  collected: 'Collected (₹)',
  refunded: 'Refunded (₹)',
  revenue: 'Net revenue (₹)',
  gamingRevenue: 'Gaming revenue (₹)',
  foodRevenue: 'Food counter sales (₹)',
  membershipRevenue: 'Membership revenue (₹)',
  tournamentRevenue: 'Tournament entries (₹)',
  bookings: 'Bookings',
  sessions: 'Sessions played',
  gamingHours: 'Gaming hours',
  occupancyPercent: 'Occupancy (%)',
  customers: 'Customers who played',
  newCustomers: 'New customers',
  returningCustomers: 'Returning customers',
  repeatRatePercent: 'Repeat rate (%)',
  avgSpendPerCustomer: 'Average spend per paying customer (₹)',
  discounts: 'Discounts given (₹)',
  expenses: 'Expenses (₹)',
  netAfterExpenses: 'Net after expenses (₹)',
  cashVariance: 'Cash drawer variance (₹)',
  gst: 'GST on invoices (₹)',
};

function sections(a: Analytics): Array<{ title: string; head: string[]; rows: unknown[][] }> {
  return [
    { title: 'Summary', head: ['Metric', `${a.from} to ${a.to}`, ...(a.compare ? [`${a.compare.from} to ${a.compare.to}`, 'Change %'] : [])], rows: (Object.keys(KPI_LABEL) as Array<keyof Kpis>).map((k) => [KPI_LABEL[k], a.kpis[k], ...(a.compare ? [a.compare.kpis[k], a.compare.change[k] ?? ''] : [])]) },
    { title: 'Revenue over time', head: ['Period', 'Collected', 'Refunded', 'Net revenue', 'Gaming hours', 'Sessions'], rows: a.series.map((s) => [s.period, s.collected, s.refunded, s.revenue, s.gamingHours, s.sessions]) },
    { title: 'Branches', head: ['Branch', 'Net revenue', 'Gaming hours', 'Occupancy %'], rows: a.byBranch.map((b) => [b.branch, b.revenue, b.gamingHours, b.occupancyPercent]) },
    { title: 'Stations', head: ['Station', 'Console', 'Booking revenue', 'Gaming hours', 'Occupancy %'], rows: a.byStation.map((s) => [s.station, s.consoleType, s.revenue, s.gamingHours, s.occupancyPercent]) },
    { title: 'Consoles', head: ['Console', 'Stations', 'Booking revenue', 'Gaming hours'], rows: a.byConsole.map((c) => [c.consoleType, c.stations, c.revenue, c.gamingHours]) },
    { title: 'Payment methods', head: ['Method', 'Payments', 'Collected', 'Refunded'], rows: a.byMethod.map((m) => [m.method, m.count, m.amount, m.refunded]) },
    { title: 'Food sales', head: ['Item', 'Quantity', 'Amount'], rows: a.food.map((f) => [f.name, f.quantity, f.amount]) },
    { title: 'Discounts', head: ['Type', 'Amount'], rows: Object.entries(a.discounts).map(([k, v]) => [k, v]) },
    { title: 'Expenses', head: ['Category', 'Amount'], rows: a.expenses.map((e) => [e.category, e.amount]) },
    { title: 'Cash reconciliation', head: ['Shifts closed', 'Shifts short', 'Total variance'], rows: [[a.cash.shiftsClosed, a.cash.shortShifts, a.cash.variance]] },
    { title: 'Customer retention', head: ['Customers', 'New', 'Returning', 'Repeat rate %'], rows: [[a.retention.customers, a.retention.new, a.retention.returning, a.retention.repeatRatePercent]] },
    { title: 'Memberships', head: ['Revenue', 'Memberships sold'], rows: [[a.memberships.revenue, a.memberships.sold]] },
  ];
}

export function analyticsCsv(a: Analytics): string {
  return sections(a)
    .map((s, i) => csvTable([s.title, ...s.head.slice(1).map(() => '')], [s.head, ...s.rows]).slice(i ? 1 : 0))
    .join('\r\n');
}

export async function analyticsXlsx(a: Analytics): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = requireTenant().name;
  wb.created = new Date();
  for (const s of sections(a)) {
    const ws = wb.addWorksheet(s.title.slice(0, 31));
    ws.addRow([`${s.title} · ${a.from} to ${a.to}`]).font = { bold: true, size: 13 };
    ws.addRow([]);
    const head = ws.addRow(s.head);
    head.font = { bold: true };
    head.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9E7F5' } }));
    for (const r of s.rows) ws.addRow(r.map((v) => (typeof v === 'string' && /^-?\d+\.\d{2}$/.test(v) ? Number(v) : v)));
    ws.columns.forEach((c, i) => (c.width = i === 0 ? 34 : 18));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function analyticsPdf(a: Analytics): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Report ${a.from} to ${a.to}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Helvetica-Bold').fontSize(16).text(`${requireTenant().name}: business report`);
    doc.font('Helvetica').fontSize(10).fillColor('#555').text(`${a.from} to ${a.to}${a.compare ? ` · compared with ${a.compare.from} to ${a.compare.to}` : ''} · generated ${localIsoDate(new Date(), requireTenant().timezone)}`).fillColor('#000');
    doc.moveDown();
    const left = 40;
    const table = (title: string, head: string[], rows: unknown[][], widths: number[]) => {
      if (doc.y > 700) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(11).text(title, left);
      doc.moveDown(0.3);
      let y = doc.y;
      const draw = (vals: unknown[], bold: boolean) => {
        let x = left;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
        vals.forEach((v, i) => {
          doc.text(String(v ?? '').replace(/₹/g, 'Rs.'), x, y, { width: widths[i]! - 4, align: i ? 'right' : 'left' });
          x += widths[i]!;
        });
        y += 13;
        if (y > 790) {
          doc.addPage();
          y = 40;
        }
      };
      draw(head, true);
      rows.forEach((r) => draw(r, false));
      doc.y = y + 8;
    };
    const s = sections(a);
    table(s[0]!.title, s[0]!.head, s[0]!.rows, a.compare ? [215, 100, 100, 100] : [315, 200]);
    table(s[1]!.title, s[1]!.head, s[1]!.rows.slice(0, 40), [90, 85, 85, 85, 85, 85]);
    table(s[3]!.title, s[3]!.head, s[3]!.rows.slice(0, 25), [150, 80, 95, 95, 95]);
    table(s[5]!.title, s[5]!.head, s[5]!.rows, [150, 110, 125, 125]);
    table(s[6]!.title, s[6]!.head, s[6]!.rows.slice(0, 15), [260, 120, 135]);
    table(s[7]!.title, s[7]!.head, s[7]!.rows, [260, 255]);
    doc.end();
  });
}

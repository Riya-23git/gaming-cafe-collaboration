import { addMoney, compareMoney, expectedDrawerCash, subtractMoney, type CashTxnTypeName } from '@gcs/shared';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { runAsTenant } from '../../tenancy/context.js';
import { platformKey } from '../../tenancy/keys.js';
import { platformDb, withPlatformAccess } from '../../tenancy/platform-db.js';
import { loadTenantSnapshot } from '../../tenancy/resolver.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { platformAudit } from './audit.js';

/**
 * Payment and ledger integrity audit (Phase 8). Recomputes every stored running total from the rows it summarises,
 * per cafe, read-only:
 *  - each payment's refunded amount = its PENDING + PROCESSED refunds, never above the amount, status consistent;
 *  - each booking's paid / refunded totals = its paid payments / reserved refunds;
 *  - each wallet balance = the sum of its ledger = the last ledger row; same for loyalty points;
 *  - closed cash drawers: expected cash recomputed from the drawer's movements, variance = counted − expected;
 *  - invoice numbers gap-free per financial year and matching the sequence counter;
 *  - tournament slot counters = registrations holding a slot;
 *  - warnings: a paid booking that ended CANCELLED/EXPIRED without a refund, online payments stuck in CREATED for
 *    over a day, drawers open for over a day, refunds PENDING for over 7 days.
 * Errors mean stored money no longer matches its ledger and need a person; the daily run records a summary that the
 * Super Admin's System status shows.
 */

export type Severity = 'error' | 'warning';
export interface Finding {
  severity: Severity;
  check: string;
  entity: string;
  id: string;
  detail: string;
}

const PAID = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as const;
const HELD_REFUND = ['PENDING', 'PROCESSED'] as const;
const DAY = 86_400_000;
const sum = (xs: Array<{ toFixed(n: number): string }>) => addMoney('0.00', ...xs.map((x) => x.toFixed(2)));

export async function checkTenantIntegrity(now = new Date()): Promise<Finding[]> {
  const db = tenantDb();
  const out: Finding[] = [];
  const push = (severity: Severity, check: string, entity: string, id: string, detail: string) => out.push({ severity, check, entity, id, detail });

  // ---- payments ↔ refunds
  const payments = await db.payment.findMany({ select: { id: true, amount: true, amountRefunded: true, status: true, bookingId: true, provider: true, createdAt: true, refunds: { select: { amount: true, status: true, createdAt: true, id: true } } } });
  for (const p of payments) {
    const held = sum(p.refunds.filter((r) => (HELD_REFUND as readonly string[]).includes(r.status)).map((r) => r.amount));
    if (compareMoney(held, p.amountRefunded.toFixed(2)) !== 0) push('error', 'payment.refunded_total', 'payment', p.id, `refunded ${p.amountRefunded.toFixed(2)} but refunds add up to ${held}`);
    if (compareMoney(p.amountRefunded.toFixed(2), p.amount.toFixed(2)) > 0) push('error', 'payment.over_refunded', 'payment', p.id, `refunded ${p.amountRefunded.toFixed(2)} of ${p.amount.toFixed(2)}`);
    if ((PAID as readonly string[]).includes(p.status)) {
      const full = compareMoney(p.amountRefunded.toFixed(2), p.amount.toFixed(2)) === 0;
      const none = compareMoney(p.amountRefunded.toFixed(2), '0.00') === 0;
      const want = full ? 'REFUNDED' : none ? 'CAPTURED' : 'PARTIALLY_REFUNDED';
      if (p.status !== want) push('error', 'payment.status', 'payment', p.id, `status ${p.status} but refunded ${p.amountRefunded.toFixed(2)} of ${p.amount.toFixed(2)} (expected ${want})`);
    } else if (compareMoney(p.amountRefunded.toFixed(2), '0.00') !== 0) {
      push('error', 'payment.refund_without_capture', 'payment', p.id, `status ${p.status} with ${p.amountRefunded.toFixed(2)} refunded`);
    }
    if (p.status === 'CREATED' && p.provider === 'RAZORPAY' && now.getTime() - p.createdAt.getTime() > DAY) push('warning', 'payment.stuck_created', 'payment', p.id, 'online payment still CREATED after a day (abandoned checkout; the sweep should have expired it)');
    for (const r of p.refunds) if (r.status === 'PENDING' && now.getTime() - r.createdAt.getTime() > 7 * DAY) push('warning', 'refund.stuck_pending', 'refund', r.id, 'refund PENDING for over 7 days: check with Razorpay');
  }

  // ---- bookings ↔ payments / refunds
  const bookings = await db.booking.findMany({ select: { id: true, bookingNumber: true, status: true, amountPaid: true, amountRefunded: true } });
  const paidByBooking = new Map<string, string>();
  for (const p of payments) if (p.bookingId && (PAID as readonly string[]).includes(p.status)) paidByBooking.set(p.bookingId, addMoney(paidByBooking.get(p.bookingId) ?? '0.00', p.amount.toFixed(2)));
  const refunds = await db.refund.findMany({ where: { bookingId: { not: null }, status: { in: [...HELD_REFUND] } }, select: { bookingId: true, amount: true } });
  const refundedByBooking = new Map<string, string>();
  for (const r of refunds) refundedByBooking.set(r.bookingId!, addMoney(refundedByBooking.get(r.bookingId!) ?? '0.00', r.amount.toFixed(2)));
  for (const b of bookings) {
    const paid = paidByBooking.get(b.id) ?? '0.00';
    const refunded = refundedByBooking.get(b.id) ?? '0.00';
    if (compareMoney(paid, b.amountPaid.toFixed(2)) !== 0) push('error', 'booking.paid_total', 'booking', b.id, `${b.bookingNumber}: amount paid ${b.amountPaid.toFixed(2)} but its payments add up to ${paid}`);
    if (compareMoney(refunded, b.amountRefunded.toFixed(2)) !== 0) push('error', 'booking.refunded_total', 'booking', b.id, `${b.bookingNumber}: refunded ${b.amountRefunded.toFixed(2)} but its refunds add up to ${refunded}`);
    const kept = subtractMoney(b.amountPaid.toFixed(2), b.amountRefunded.toFixed(2));
    if ((b.status === 'EXPIRED' || b.status === 'CANCELLED') && compareMoney(kept, '0.00') > 0 && b.status === 'EXPIRED') push('warning', 'booking.paid_but_expired', 'booking', b.id, `${b.bookingNumber}: EXPIRED but ${kept} is kept (a late payment should be refunded)`);
  }

  // ---- wallets and loyalty
  const users = await db.user.findMany({ where: { OR: [{ walletBalance: { not: 0 } }, { loyaltyPoints: { not: 0 } }, { walletTransactions: { some: {} } }, { loyaltyTransactions: { some: {} } }] }, select: { id: true, phone: true, walletBalance: true, loyaltyPoints: true } });
  for (const u of users) {
    const [w, wLast, l, lLast] = await Promise.all([
      db.walletTransaction.aggregate({ where: { userId: u.id }, _sum: { amount: true } }),
      db.walletTransaction.findFirst({ where: { userId: u.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { balanceAfter: true } }),
      db.loyaltyTransaction.aggregate({ where: { userId: u.id }, _sum: { points: true } }),
      db.loyaltyTransaction.findFirst({ where: { userId: u.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { balanceAfter: true } }),
    ]);
    const ledger = (w._sum.amount ?? 0).toFixed(2);
    if (compareMoney(ledger, u.walletBalance.toFixed(2)) !== 0) push('error', 'wallet.balance', 'user', u.id, `wallet ${u.walletBalance.toFixed(2)} but its ledger adds up to ${ledger}`);
    if (wLast && compareMoney(wLast.balanceAfter.toFixed(2), u.walletBalance.toFixed(2)) !== 0) push('error', 'wallet.last_balance', 'user', u.id, `wallet ${u.walletBalance.toFixed(2)} but the last ledger row says ${wLast.balanceAfter.toFixed(2)}`);
    if (compareMoney(u.walletBalance.toFixed(2), '0.00') < 0) push('error', 'wallet.negative', 'user', u.id, `negative wallet ${u.walletBalance.toFixed(2)}`);
    const points = l._sum.points ?? 0;
    if (points !== u.loyaltyPoints) push('error', 'loyalty.balance', 'user', u.id, `points ${u.loyaltyPoints} but the ledger adds up to ${points}`);
    if (lLast && lLast.balanceAfter !== u.loyaltyPoints) push('error', 'loyalty.last_balance', 'user', u.id, `points ${u.loyaltyPoints} but the last ledger row says ${lLast.balanceAfter}`);
    if (u.loyaltyPoints < 0) push('error', 'loyalty.negative', 'user', u.id, `negative points ${u.loyaltyPoints}`);
  }

  // ---- cash drawers
  const shifts = await db.staffShift.findMany({ select: { id: true, status: true, openedAt: true, expectedClosingCash: true, actualClosingCash: true, variance: true, cashTransactions: { select: { type: true, amount: true } } } });
  for (const s of shifts) {
    if (s.status === 'OPEN' && now.getTime() - s.openedAt.getTime() > DAY) push('warning', 'shift.open_long', 'staff_shift', s.id, 'cash drawer open for over a day');
    if (s.status !== 'CLOSED' || !s.expectedClosingCash || !s.actualClosingCash) continue;
    const expected = expectedDrawerCash(s.cashTransactions.filter((t) => t.type !== 'CLOSING').map((t) => ({ type: t.type as CashTxnTypeName, amount: t.amount.toFixed(2) })));
    if (compareMoney(expected, s.expectedClosingCash.toFixed(2)) !== 0) push('error', 'shift.expected_cash', 'staff_shift', s.id, `expected ${s.expectedClosingCash.toFixed(2)} but the drawer movements give ${expected}`);
    const variance = subtractMoney(s.actualClosingCash.toFixed(2), s.expectedClosingCash.toFixed(2));
    if (!s.variance || compareMoney(variance, s.variance.toFixed(2)) !== 0) push('error', 'shift.variance', 'staff_shift', s.id, `variance ${s.variance?.toFixed(2) ?? '-'} but counted − expected = ${variance}`);
  }

  // ---- invoice numbering (gap-free per financial year, matches the sequence)
  const [invoices, seqs] = await Promise.all([db.taxInvoice.findMany({ select: { invoiceNumber: true } }), db.numberSequence.findMany({ where: { key: { startsWith: 'invoice-' } }, select: { key: true, prefix: true, current: true } })]);
  for (const s of seqs) {
    const nums = invoices.filter((i) => i.invoiceNumber.startsWith(`${s.prefix}-`)).map((i) => Number(i.invoiceNumber.slice(s.prefix.length + 1))).sort((a, b) => a - b);
    const dupes = nums.filter((n, i) => i > 0 && nums[i - 1] === n);
    if (dupes.length) push('error', 'invoice.duplicate_number', 'number_sequence', s.key, `duplicate numbers ${dupes.slice(0, 5).join(', ')}`);
    const missing: number[] = [];
    for (let n = 1, i = 0; n <= s.current && missing.length < 5; n++) {
      while (i < nums.length && nums[i]! < n) i++;
      if (nums[i] !== n) missing.push(n);
    }
    if (missing.length) push('error', 'invoice.gap', 'number_sequence', s.key, `${s.prefix}: numbers missing ${missing.join(', ')} (counter at ${s.current})`);
    if ((nums.at(-1) ?? 0) > s.current) push('error', 'invoice.beyond_counter', 'number_sequence', s.key, `${s.prefix}: invoice ${nums.at(-1)} beyond counter ${s.current}`);
  }

  // ---- tournament slot counters
  const tournaments = await db.tournament.findMany({ select: { id: true, title: true, registeredCount: true, maxSlots: true, _count: { select: { tournamentRegistrations: { where: { status: { in: ['CONFIRMED', 'PENDING_PAYMENT'] } } } } } } });
  for (const t of tournaments) {
    const holding = t._count.tournamentRegistrations;
    if (holding !== t.registeredCount) push('error', 'tournament.slots', 'tournament', t.id, `${t.title}: counter ${t.registeredCount} but ${holding} registrations hold a slot`);
    if (t.registeredCount > t.maxSlots) push('error', 'tournament.overbooked', 'tournament', t.id, `${t.title}: ${t.registeredCount} of ${t.maxSlots} slots`);
  }
  return out;
}

export interface IntegrityReport {
  at: string;
  tenants: number;
  errors: number;
  warnings: number;
  byTenant: Array<{ tenantId: string; slug: string; findings: Finding[] }>;
}

const SYSTEM = { actor: { type: 'SYSTEM' as const, job: 'integrity' }, reason: 'payment & ledger integrity audit' };
export const INTEGRITY_KEY = () => platformKey('integrity', 'last');

/**
 * Runs the audit for every live cafe; stores a summary for System status and writes errors to the platform log.
 * `record: false` only reads — used when checking a restored backup copy, so the live report and log are untouched.
 */
export async function runIntegrityAudit(now = new Date(), { record = true }: { record?: boolean } = {}): Promise<IntegrityReport> {
  const tenants = await withPlatformAccess(SYSTEM, () => platformDb().tenant.findMany({ where: { status: { in: ['ACTIVE', 'TRIAL', 'SUSPENDED'] } }, select: { id: true, slug: true } }));
  const report: IntegrityReport = { at: now.toISOString(), tenants: tenants.length, errors: 0, warnings: 0, byTenant: [] };
  for (const t of tenants) {
    const snap = await loadTenantSnapshot(t.id);
    if (!snap) continue;
    try {
      const findings = await runAsTenant(snap, () => checkTenantIntegrity(now));
      report.errors += findings.filter((f) => f.severity === 'error').length;
      report.warnings += findings.filter((f) => f.severity === 'warning').length;
      if (findings.length) report.byTenant.push({ tenantId: t.id, slug: t.slug, findings: findings.slice(0, 200) });
    } catch (err) {
      logger.error({ err, tenantId: t.id }, 'integrity audit failed for a tenant');
      report.errors += 1;
      report.byTenant.push({ tenantId: t.id, slug: t.slug, findings: [{ severity: 'error', check: 'audit.failed', entity: 'tenant', id: t.id, detail: (err as Error).message.slice(0, 300) }] });
    }
  }
  if (!record) return report;
  try {
    await redis().set(INTEGRITY_KEY(), JSON.stringify(report), 'EX', 8 * DAY / 1000);
  } catch (err) {
    logger.warn({ err }, 'could not store the integrity report');
  }
  if (report.errors) {
    logger.error({ errors: report.errors, warnings: report.warnings, tenants: report.byTenant.map((t) => t.slug) }, 'integrity audit found money/ledger mismatches');
    await withPlatformAccess(SYSTEM, () => platformAudit({ action: 'integrity.errors_found', targetType: 'platform', metadata: { errors: report.errors, warnings: report.warnings, tenants: report.byTenant.filter((t) => t.findings.some((f) => f.severity === 'error')).map((t) => t.slug) }, adminId: null }));
  }
  return report;
}

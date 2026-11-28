import { fromPaise, toPaise } from './money.js';

/**
 * Pure money rules for bookings. Everything is integer paise; inputs/outputs are decimal strings.
 * Shared by the API (authoritative) and the customer site (previews only — the server recomputes).
 */

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export interface CouponRule {
  type: 'PERCENT' | 'FLAT';
  value: string;
  maxDiscount: string | null;
  minOrderAmount: string | null;
}

/** Discount a coupon gives on `eligible` (the part of the bill in the coupon's scope). Never exceeds it. */
export function couponDiscount(rule: CouponRule, eligible: string): { ok: true; discount: string } | { ok: false; reason: 'BELOW_MINIMUM' } {
  const base = toPaise(eligible);
  if (rule.minOrderAmount && base < toPaise(rule.minOrderAmount)) return { ok: false, reason: 'BELOW_MINIMUM' };
  let d = rule.type === 'FLAT' ? toPaise(rule.value) : (base * toPaise(rule.value)) / 10_000n; // percent stored ×100 by toPaise
  if (rule.maxDiscount) d = d < toPaise(rule.maxDiscount) ? d : toPaise(rule.maxDiscount);
  if (d > base) d = base;
  if (d < 0n) d = 0n;
  return { ok: true, discount: fromPaise(d) };
}

/** Advance to pay online: `percent`% of the total, rounded UP to the paisa (the cafe is never short). */
export function advanceAmount(total: string, percent: number): string {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new RangeError('percent must be 0–100');
  return fromPaise(ceilDiv(toPaise(total) * BigInt(percent), 100n));
}

/** At most this share of the payable amount can be covered by loyalty points. */
export const MAX_LOYALTY_REDEMPTION_PERCENT = 50;

/**
 * How many of `requested` points can be redeemed against `payable`, and the resulting discount.
 * Whole points only; the discount never exceeds MAX_LOYALTY_REDEMPTION_PERCENT of payable.
 */
export function loyaltyRedemption(requested: number, available: number, pointValue: string, payable: string): { points: number; discount: string } {
  const value = toPaise(pointValue);
  if (requested <= 0 || available <= 0 || value <= 0n) return { points: 0, discount: '0.00' };
  const cap = (toPaise(payable) * BigInt(MAX_LOYALTY_REDEMPTION_PERCENT)) / 100n;
  const maxByCap = Number(cap / value);
  const points = Math.max(0, Math.min(requested, available, maxByCap));
  return { points, discount: fromPaise(BigInt(points) * value) };
}

/** Points earned for money actually paid: `per100` points per ₹100, rounded down. */
export function loyaltyEarned(amountPaid: string, per100: number): number {
  if (per100 <= 0) return 0;
  const p = toPaise(amountPaid);
  return p <= 0n ? 0 : Number((p * BigInt(per100)) / 10_000n);
}

export interface CancellationPolicy {
  cutoffMinutes: number;
  refundPercent: number;
}

/**
 * Refund a customer gets for cancelling: `refundPercent`% of what is still refundable when cancelled at least
 * `cutoffMinutes` before the start; nothing after the cutoff or once the session has started.
 */
export function cancellationRefund(
  policy: CancellationPolicy,
  startAt: Date,
  now: Date,
  amountPaid: string,
  amountRefunded = '0.00',
): { allowed: boolean; beforeCutoff: boolean; percent: number; amount: string } {
  if (now >= startAt) return { allowed: false, beforeCutoff: false, percent: 0, amount: '0.00' };
  const refundable = toPaise(amountPaid) - toPaise(amountRefunded);
  const beforeCutoff = startAt.getTime() - now.getTime() >= policy.cutoffMinutes * 60_000;
  const percent = beforeCutoff ? policy.refundPercent : 0;
  const amount = refundable > 0n ? (refundable * BigInt(percent)) / 100n : 0n;
  return { allowed: true, beforeCutoff, percent, amount: fromPaise(amount) };
}

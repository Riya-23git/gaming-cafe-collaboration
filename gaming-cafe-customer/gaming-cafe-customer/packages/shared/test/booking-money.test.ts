import { describe, expect, it } from 'vitest';
import { advanceAmount, cancellationRefund, couponDiscount, loyaltyEarned, loyaltyRedemption, MAX_LOYALTY_REDEMPTION_PERCENT } from '../src/booking-money.js';
import { transitionBooking } from '../src/booking-state.js';

describe('couponDiscount', () => {
  it('percent with cap, flat, minimum order, never above the bill', () => {
    expect(couponDiscount({ type: 'PERCENT', value: '10', maxDiscount: null, minOrderAmount: null }, '450.00')).toEqual({ ok: true, discount: '45.00' });
    expect(couponDiscount({ type: 'PERCENT', value: '12.5', maxDiscount: null, minOrderAmount: null }, '99.99')).toEqual({ ok: true, discount: '12.49' });
    expect(couponDiscount({ type: 'PERCENT', value: '50', maxDiscount: '100.00', minOrderAmount: null }, '600.00')).toEqual({ ok: true, discount: '100.00' });
    expect(couponDiscount({ type: 'FLAT', value: '200', maxDiscount: null, minOrderAmount: null }, '150.00')).toEqual({ ok: true, discount: '150.00' });
    expect(couponDiscount({ type: 'FLAT', value: '50', maxDiscount: null, minOrderAmount: '300.00' }, '299.99')).toEqual({ ok: false, reason: 'BELOW_MINIMUM' });
  });
});

describe('advanceAmount', () => {
  it('rounds up to the paisa and covers 0% and 100%', () => {
    expect(advanceAmount('300.00', 100)).toBe('300.00');
    expect(advanceAmount('300.00', 0)).toBe('0.00');
    expect(advanceAmount('100.01', 50)).toBe('50.01');
    expect(advanceAmount('99.99', 33)).toBe('33.00');
    expect(() => advanceAmount('10.00', 101)).toThrow();
  });
});

describe('loyalty', () => {
  it('redeems whole points up to the cap and available balance', () => {
    expect(MAX_LOYALTY_REDEMPTION_PERCENT).toBe(50);
    expect(loyaltyRedemption(500, 1000, '1.00', '300.00')).toEqual({ points: 150, discount: '150.00' });
    expect(loyaltyRedemption(40, 30, '1.00', '300.00')).toEqual({ points: 30, discount: '30.00' });
    expect(loyaltyRedemption(100, 100, '0.25', '10.00')).toEqual({ points: 20, discount: '5.00' });
    expect(loyaltyRedemption(0, 100, '1.00', '300.00')).toEqual({ points: 0, discount: '0.00' });
  });
  it('earns per ₹100 paid, rounded down', () => {
    expect(loyaltyEarned('300.00', 5)).toBe(15);
    expect(loyaltyEarned('199.99', 5)).toBe(9);
    expect(loyaltyEarned('0.00', 5)).toBe(0);
    expect(loyaltyEarned('500.00', 0)).toBe(0);
  });
});

describe('cancellationRefund', () => {
  const start = new Date('2026-12-01T12:00:00Z');
  const policy = { cutoffMinutes: 120, refundPercent: 80 };
  it('refunds the policy percentage before the cutoff, nothing after, not allowed once started', () => {
    expect(cancellationRefund(policy, start, new Date('2026-12-01T09:59:00Z'), '300.00')).toEqual({ allowed: true, beforeCutoff: true, percent: 80, amount: '240.00' });
    expect(cancellationRefund(policy, start, new Date('2026-12-01T10:00:00Z'), '300.00')).toMatchObject({ beforeCutoff: true, amount: '240.00' });
    expect(cancellationRefund(policy, start, new Date('2026-12-01T10:00:01Z'), '300.00')).toEqual({ allowed: true, beforeCutoff: false, percent: 0, amount: '0.00' });
    expect(cancellationRefund(policy, start, start, '300.00')).toMatchObject({ allowed: false });
  });
  it('only refunds what has not been refunded yet', () => {
    expect(cancellationRefund({ cutoffMinutes: 0, refundPercent: 100 }, start, new Date('2026-12-01T08:00:00Z'), '300.00', '100.00').amount).toBe('200.00');
  });
});

describe('late payment recovery transition', () => {
  it('only system/webhook may move EXPIRED back to CONFIRMED', () => {
    expect(transitionBooking('EXPIRED', 'LATE_PAYMENT_RECOVERED', 'WEBHOOK')).toEqual({ ok: true, to: 'CONFIRMED', releasesSlots: false });
    expect(transitionBooking('EXPIRED', 'LATE_PAYMENT_RECOVERED', 'CUSTOMER')).toEqual({ ok: false, reason: 'ACTOR_NOT_ALLOWED' });
    expect(transitionBooking('CANCELLED', 'LATE_PAYMENT_RECOVERED', 'SYSTEM')).toEqual({ ok: false, reason: 'INVALID_TRANSITION' });
  });
});

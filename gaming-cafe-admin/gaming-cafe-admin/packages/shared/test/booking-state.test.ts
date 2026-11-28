import { describe, expect, it } from 'vitest';
import { BOOKING_STATUSES } from '@gcs/types';
import { BOOKING_TRANSITIONS, latePaymentAction, transitionBooking } from '../src/booking-state.js';
import { canTransitionPayment, isStaleTransition } from '../src/payment-state.js';

describe('booking state machine', () => {
  it('covers every status', () => {
    expect(Object.keys(BOOKING_TRANSITIONS).sort()).toEqual([...BOOKING_STATUSES].sort());
  });

  it('confirms only from system/webhook payment capture, never from the customer', () => {
    expect(transitionBooking('PENDING_PAYMENT', 'PAYMENT_CAPTURED', 'WEBHOOK')).toEqual({ ok: true, to: 'CONFIRMED', releasesSlots: false });
    expect(transitionBooking('PENDING_PAYMENT', 'PAYMENT_CAPTURED', 'CUSTOMER')).toEqual({ ok: false, reason: 'ACTOR_NOT_ALLOWED' });
  });

  it('releases slots when a hold expires or a booking is cancelled', () => {
    expect(transitionBooking('HELD', 'HOLD_EXPIRED', 'SYSTEM')).toMatchObject({ ok: true, to: 'EXPIRED', releasesSlots: true });
    expect(transitionBooking('CONFIRMED', 'CANCEL', 'CUSTOMER')).toMatchObject({ ok: true, to: 'CANCELLED', releasesSlots: true });
  });

  it('terminal states accept no events', () => {
    for (const s of ['COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] as const) {
      expect(transitionBooking(s, 'CANCEL', 'STAFF').ok).toBe(false);
      expect(transitionBooking(s, 'PAYMENT_CAPTURED', 'WEBHOOK').ok).toBe(false);
    }
  });

  it('customers cannot check themselves in or start sessions', () => {
    expect(transitionBooking('CONFIRMED', 'CHECK_IN', 'CUSTOMER').ok).toBe(false);
    expect(transitionBooking('CONFIRMED', 'START_SESSION', 'CUSTOMER').ok).toBe(false);
  });

  it('decides what to do with a late payment', () => {
    expect(latePaymentAction('PENDING_PAYMENT')).toBe('CONFIRM');
    expect(latePaymentAction('EXPIRED')).toBe('REACQUIRE_OR_REFUND');
    expect(latePaymentAction('CONFIRMED')).toBe('ALREADY_CONFIRMED');
    expect(latePaymentAction('CANCELLED')).toBe('REFUND');
  });
});

describe('payment state machine', () => {
  it('allows retry success after failure but never un-refunding', () => {
    expect(canTransitionPayment('FAILED', 'CAPTURED')).toBe(true);
    expect(canTransitionPayment('REFUNDED', 'CAPTURED')).toBe(false);
    expect(canTransitionPayment('CAPTURED', 'FAILED')).toBe(false);
  });

  it('flags out-of-order webhooks as stale', () => {
    expect(isStaleTransition('CAPTURED', 'FAILED')).toBe(true);
    expect(isStaleTransition('PENDING', 'CAPTURED')).toBe(false);
  });
});

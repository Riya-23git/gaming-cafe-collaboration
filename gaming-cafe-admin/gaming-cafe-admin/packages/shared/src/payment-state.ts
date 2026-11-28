import type { PaymentStatus } from '@gcs/types';

/**
 * Payment lifecycle. Transitions are driven by verified provider data (webhook or server-side
 * fetch from Razorpay) — never by a frontend callback alone.
 */
const PAYMENT_TRANSITIONS: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  CREATED: ['PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED'],
  PENDING: ['AUTHORIZED', 'CAPTURED', 'FAILED'],
  AUTHORIZED: ['CAPTURED', 'FAILED'],
  // FAILED → CAPTURED happens when a retry on the same Razorpay order succeeds
  FAILED: ['PENDING', 'AUTHORIZED', 'CAPTURED'],
  CAPTURED: ['PARTIALLY_REFUNDED', 'REFUNDED'],
  PARTIALLY_REFUNDED: ['PARTIALLY_REFUNDED', 'REFUNDED'],
  REFUNDED: [],
};

export function canTransitionPayment(from: PaymentStatus, to: PaymentStatus): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

/** Status ordering used to ignore out-of-order webhooks (e.g. payment.failed arriving after captured). */
const RANK: Record<PaymentStatus, number> = {
  CREATED: 0,
  PENDING: 1,
  FAILED: 1,
  AUTHORIZED: 2,
  CAPTURED: 3,
  PARTIALLY_REFUNDED: 4,
  REFUNDED: 5,
};

export function isStaleTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return RANK[to] < RANK[from];
}

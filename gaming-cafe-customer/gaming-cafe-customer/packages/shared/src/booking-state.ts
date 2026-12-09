import type { ActorType, BookingStatus } from '@gcs/types';

/**
 * Explicit booking state machine. The backend is the only authority on transitions;
 * frontends never send a status — they send intents (pay, cancel, check-in) that map to events.
 *
 *  HELD ──pay_initiated──▶ PENDING_PAYMENT ──payment_captured──▶ CONFIRMED ──check_in──▶ CHECKED_IN ──start──▶ IN_PROGRESS ──complete──▶ COMPLETED
 *   │  ╲                       │      │                              │   ╲                     │
 *   │   ╲payment_captured      │      └─hold_expired─▶ EXPIRED       │    └─mark_no_show─▶ NO_SHOW
 *   │    (zero-advance/POS)    │                                     │
 *   └─hold_expired─▶ EXPIRED   └─cancel─▶ CANCELLED                  └─cancel─▶ CANCELLED
 */
export type BookingEvent =
  | 'PAY_INITIATED'
  | 'PAYMENT_CAPTURED'
  | 'CONFIRM_WITHOUT_PAYMENT'
  | 'HOLD_EXPIRED'
  | 'CANCEL'
  | 'CHECK_IN'
  | 'START_SESSION'
  | 'COMPLETE'
  | 'MARK_NO_SHOW'
  /** Payment captured after the hold expired and the same slots could be re-taken atomically. */
  | 'LATE_PAYMENT_RECOVERED';

interface TransitionDef {
  to: BookingStatus;
  actors: readonly ActorType[];
}

const SYSTEM_ACTORS = ['SYSTEM', 'WEBHOOK'] as const satisfies readonly ActorType[];

export const BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, Partial<Record<BookingEvent, TransitionDef>>>> = {
  HELD: {
    PAY_INITIATED: { to: 'PENDING_PAYMENT', actors: ['CUSTOMER', 'STAFF', 'SYSTEM'] },
    PAYMENT_CAPTURED: { to: 'CONFIRMED', actors: SYSTEM_ACTORS },
    CONFIRM_WITHOUT_PAYMENT: { to: 'CONFIRMED', actors: ['STAFF', 'SYSTEM'] },
    HOLD_EXPIRED: { to: 'EXPIRED', actors: ['SYSTEM'] },
    CANCEL: { to: 'CANCELLED', actors: ['CUSTOMER', 'STAFF', 'SYSTEM'] },
  },
  PENDING_PAYMENT: {
    PAYMENT_CAPTURED: { to: 'CONFIRMED', actors: SYSTEM_ACTORS },
    HOLD_EXPIRED: { to: 'EXPIRED', actors: ['SYSTEM'] },
    CANCEL: { to: 'CANCELLED', actors: ['CUSTOMER', 'STAFF', 'SYSTEM'] },
  },
  CONFIRMED: {
    CHECK_IN: { to: 'CHECKED_IN', actors: ['STAFF'] },
    START_SESSION: { to: 'IN_PROGRESS', actors: ['STAFF'] },
    CANCEL: { to: 'CANCELLED', actors: ['CUSTOMER', 'STAFF', 'SYSTEM'] },
    MARK_NO_SHOW: { to: 'NO_SHOW', actors: ['STAFF', 'SYSTEM'] },
  },
  CHECKED_IN: {
    START_SESSION: { to: 'IN_PROGRESS', actors: ['STAFF'] },
    CANCEL: { to: 'CANCELLED', actors: ['STAFF'] },
  },
  IN_PROGRESS: {
    // A customer may end their own session when the countdown is over (the session endpoint checks the timing).
    COMPLETE: { to: 'COMPLETED', actors: ['STAFF', 'SYSTEM', 'CUSTOMER'] },
  },
  COMPLETED: {},
  CANCELLED: {},
  EXPIRED: {
    LATE_PAYMENT_RECOVERED: { to: 'CONFIRMED', actors: SYSTEM_ACTORS },
  },
  NO_SHOW: {},
};

/** Statuses whose booking_slots rows must exist (they occupy the station). */
export const SLOT_HOLDING_STATUSES: readonly BookingStatus[] = ['HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'];

export const TERMINAL_BOOKING_STATUSES: readonly BookingStatus[] = ['COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'];

export type TransitionResult =
  | { ok: true; to: BookingStatus; releasesSlots: boolean }
  | { ok: false; reason: 'INVALID_TRANSITION' | 'ACTOR_NOT_ALLOWED' };

export function transitionBooking(from: BookingStatus, event: BookingEvent, actor: ActorType): TransitionResult {
  const def = BOOKING_TRANSITIONS[from][event];
  if (!def) return { ok: false, reason: 'INVALID_TRANSITION' };
  if (!def.actors.includes(actor)) return { ok: false, reason: 'ACTOR_NOT_ALLOWED' };
  const releasesSlots = SLOT_HOLDING_STATUSES.includes(from) && !SLOT_HOLDING_STATUSES.includes(def.to);
  return { ok: true, to: def.to, releasesSlots };
}

/**
 * A payment captured after the hold expired ("late payment success"): the booking is EXPIRED and its
 * slots were released. The payment engine must try to re-acquire the same slots atomically; if that
 * fails, the payment is refunded automatically. This helper encodes that decision.
 */
export function latePaymentAction(current: BookingStatus): 'CONFIRM' | 'REACQUIRE_OR_REFUND' | 'ALREADY_CONFIRMED' | 'REFUND' {
  switch (current) {
    case 'HELD':
    case 'PENDING_PAYMENT':
      return 'CONFIRM';
    case 'EXPIRED':
      return 'REACQUIRE_OR_REFUND';
    case 'CONFIRMED':
    case 'CHECKED_IN':
    case 'IN_PROGRESS':
    case 'COMPLETED':
      return 'ALREADY_CONFIRMED';
    case 'CANCELLED':
    case 'NO_SHOW':
      return 'REFUND';
  }
}

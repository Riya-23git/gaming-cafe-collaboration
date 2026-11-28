import { ATOMIC_SLOT_MINUTES } from './slots.js';
import { fromPaise, toPaise } from './money.js';

/* ───────────────────────── Food orders (kitchen) ───────────────────────── */

export type OrderStatusName = 'PENDING' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
export type OrderEvent = 'CONFIRM' | 'START' | 'READY' | 'SERVE' | 'CANCEL';

/**
 * Kitchen flow. PENDING = an online pre-order waiting for its session; CONFIRMED = sent to the kitchen.
 * Cancelling is allowed until the food is served; stock is returned when nothing was prepared yet.
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatusName, Partial<Record<OrderEvent, OrderStatusName>>>> = {
  PENDING: { CONFIRM: 'CONFIRMED', CANCEL: 'CANCELLED' },
  CONFIRMED: { START: 'PREPARING', READY: 'READY', CANCEL: 'CANCELLED' },
  PREPARING: { READY: 'READY', CANCEL: 'CANCELLED' },
  READY: { SERVE: 'SERVED', CANCEL: 'CANCELLED' },
  SERVED: {},
  CANCELLED: {},
};

export function transitionOrder(from: OrderStatusName, event: OrderEvent): OrderStatusName | null {
  return ORDER_TRANSITIONS[from][event] ?? null;
}

/** Whether cancelling in this status puts the items back into stock (nothing has been cooked yet). */
export function cancelReturnsStock(from: OrderStatusName): boolean {
  return from === 'PENDING' || from === 'CONFIRMED';
}

export const KITCHEN_OPEN_STATUSES: readonly OrderStatusName[] = ['CONFIRMED', 'PREPARING', 'READY'];

/* ───────────────────────── Gaming sessions ───────────────────────── */

export const SESSION_WARNING_MINUTES = 5;

export interface SessionClock {
  status: 'ACTIVE' | 'PAUSED' | 'ENDED';
  scheduledEndAt: Date;
  pausedAt: Date | null;
}

/**
 * Seconds left in a session. While paused the clock is frozen at the moment of pausing (the paused time is
 * added back to the end when the session resumes). Negative = overtime.
 */
export function remainingSeconds(s: SessionClock, now: Date): number {
  const at = s.status === 'PAUSED' && s.pausedAt ? s.pausedAt : now;
  return Math.floor((s.scheduledEndAt.getTime() - at.getTime()) / 1000);
}

export function needsWarning(s: SessionClock & { warningSentAt: Date | null }, now: Date): boolean {
  if (s.status !== 'ACTIVE' || s.warningSentAt) return false;
  const left = remainingSeconds(s, now);
  return left > 0 && left <= SESSION_WARNING_MINUTES * 60;
}

/**
 * Billable overtime: nothing within the grace period; beyond it, whole 15-minute blocks (rounded up)
 * counted from the scheduled end — so 6 minutes over with a 5-minute grace bills 15 minutes.
 */
export function billableOvertimeMinutes(scheduledEndAt: Date, endedAt: Date, graceMinutes: number): number {
  const overSeconds = (endedAt.getTime() - scheduledEndAt.getTime()) / 1000;
  if (overSeconds <= graceMinutes * 60) return 0;
  return Math.ceil(overSeconds / 60 / ATOMIC_SLOT_MINUTES) * ATOMIC_SLOT_MINUTES;
}

/** Minutes a pause lasted, rounded up to whole minutes (added back to the session end on resume). */
export function pausedMinutes(pausedAt: Date, resumedAt: Date): number {
  return Math.max(0, Math.ceil((resumedAt.getTime() - pausedAt.getTime()) / 60_000));
}

/** First 15-minute grid point at or before `d`. */
export function floorToSlot(d: Date): Date {
  const ms = ATOMIC_SLOT_MINUTES * 60_000;
  return new Date(Math.floor(d.getTime() / ms) * ms);
}

/** First 15-minute grid point at or after `d`. */
export function ceilToSlot(d: Date): Date {
  const ms = ATOMIC_SLOT_MINUTES * 60_000;
  return new Date(Math.ceil(d.getTime() / ms) * ms);
}

/* ───────────────────────── Cash drawer ───────────────────────── */

export type CashTxnTypeName = 'OPENING' | 'SALE' | 'REFUND' | 'PAYOUT' | 'DEPOSIT' | 'ADJUSTMENT' | 'CLOSING';

/**
 * Cash that should be in the drawer. Amounts are stored signed as they affect the drawer
 * (SALE/DEPOSIT positive, REFUND/PAYOUT negative, ADJUSTMENT either); OPENING is the float; CLOSING is ignored.
 */
export function expectedDrawerCash(txns: Array<{ type: CashTxnTypeName; amount: string }>): string {
  return fromPaise(txns.filter((t) => t.type !== 'CLOSING').reduce((s, t) => s + toPaise(t.amount), 0n));
}

/** Signed drawer effect for a movement of `amount` (always given as a positive number). */
export function signedCash(type: Exclude<CashTxnTypeName, 'ADJUSTMENT' | 'CLOSING'>, amount: string): string {
  const p = toPaise(amount);
  if (p < 0n) throw new RangeError('amount must be positive');
  return fromPaise(type === 'REFUND' || type === 'PAYOUT' ? -p : p);
}

/** Change to hand back for cash tendered against an amount due (never negative). */
export function changeDue(tendered: string, due: string): string {
  const d = toPaise(tendered) - toPaise(due);
  return fromPaise(d > 0n ? d : 0n);
}

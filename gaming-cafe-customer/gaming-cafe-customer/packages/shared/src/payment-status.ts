import { fromPaise, toPaise } from './money.js';

/**
 * Booking PAYMENT status, kept separate from the booking status (an online booking can be CONFIRMED and UNPAID).
 * It is never stored: it is derived from the booking's ledger totals (amount_paid / amount_refunded are only
 * moved by recorded payment and refund rows), so it can never disagree with the transactions.
 */
export const BOOKING_PAYMENT_STATUSES = ['UNPAID', 'PARTIALLY_PAID', 'PAID', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'] as const;
export type BookingPaymentStatus = (typeof BOOKING_PAYMENT_STATUSES)[number];

export const PAYMENT_STATUS_LABEL: Readonly<Record<BookingPaymentStatus, string>> = {
  UNPAID: 'Unpaid',
  PARTIALLY_PAID: 'Partially paid',
  PAID: 'Paid',
  REFUND_PENDING: 'Refund pending',
  PARTIALLY_REFUNDED: 'Partially refunded',
  REFUNDED: 'Refunded',
};

type Amount = string | { toFixed(n: number): string };
const paise = (v: Amount) => toPaise(typeof v === 'string' ? v : v.toFixed(2));

export function bookingPaymentStatus(b: { total: Amount; amountPaid: Amount; amountRefunded: Amount; pendingRefunds?: number }): BookingPaymentStatus {
  const paid = paise(b.amountPaid);
  const refunded = paise(b.amountRefunded);
  const total = paise(b.total);
  if ((b.pendingRefunds ?? 0) > 0) return 'REFUND_PENDING';
  if (refunded > 0n) return paid - refunded <= 0n ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
  if (paid <= 0n) return total <= 0n ? 'PAID' : 'UNPAID';
  return paid >= total ? 'PAID' : 'PARTIALLY_PAID';
}

/** Total, net paid and outstanding for display (outstanding is never negative). */
export function bookingMoney(b: { total: Amount; amountPaid: Amount; amountRefunded: Amount }): { total: string; paid: string; outstanding: string } {
  const net = paise(b.amountPaid) - paise(b.amountRefunded);
  const due = paise(b.total) - net;
  return { total: fromPaise(paise(b.total)), paid: fromPaise(net), outstanding: fromPaise(due > 0n ? due : 0n) };
}

export interface TenderLike {
  method: string;
  amount: string;
  reference?: string | undefined;
  tendered?: string | undefined;
}

/**
 * Spreads one set of counter tenders over several bills (a group booking of several stations paid together):
 * each bill takes from the tenders in order until it is covered. Returns the tenders for each bill (same order as
 * `dues`); throws if the tenders add up to more than the bills together. Cash "tendered" stays on the first part
 * of a split cash tender only (change is shown once).
 */
export function allocateTenders<T extends TenderLike>(dues: string[], tenders: T[]): T[][] {
  const left = tenders.map((t) => paise(t.amount));
  const totalDue = dues.reduce((s, d) => s + paise(d), 0n);
  const totalPaid = left.reduce((s, v) => s + v, 0n);
  if (totalPaid > totalDue) throw new RangeError('Tenders exceed the amount due');
  const tenderedUsed = new Set<number>();
  return dues.map((due) => {
    let need = paise(due);
    const out: T[] = [];
    for (let i = 0; i < tenders.length && need > 0n; i++) {
      const take = left[i]! < need ? left[i]! : need;
      if (take <= 0n) continue;
      left[i] = left[i]! - take;
      need -= take;
      const t = tenders[i]!;
      const part = { ...t, amount: fromPaise(take) };
      if (t.tendered !== undefined) {
        if (tenderedUsed.has(i)) delete (part as TenderLike).tendered;
        else tenderedUsed.add(i);
      }
      out.push(part);
    }
    return out;
  });
}

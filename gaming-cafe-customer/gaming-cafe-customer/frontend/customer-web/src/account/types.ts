import type { ConsoleType } from '../lib/types.js';

export type BookingStatus = 'HELD' | 'PENDING_PAYMENT' | 'CONFIRMED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED' | 'NO_SHOW';

export interface QuoteResponse {
  stationId: string;
  stationName: string;
  consoleType: ConsoleType;
  startAt: string;
  endAt: string;
  durationMinutes: number;
  players: number;
  session: { subtotal: string; segments: Array<{ minutes: number; hourlyRate: string; ruleName: string; amount: string }> };
  sessionSubtotal: string;
  food: Array<{ menuItemId: string; name: string; unitPrice: string; quantity: number; lineTotal: string }>;
  foodSubtotal: string;
  subtotal: string;
  membershipDiscount: string;
  membershipName: string | null;
  membership: { id: string; name: string; hoursRemaining: string; availableMinutes: number; minutesCovered: number; hoursValue: string; discountPercent: string } | null;
  coupon: { status: 'NONE' } | { status: 'APPLIED'; code: string; discount: string; description: string | null } | { status: 'INVALID'; code: string; message: string };
  couponDiscount: string;
  loyalty: { available: number; requested: number; redeemed: number; discount: string; pointValue: string };
  total: string;
  advancePercent: number;
  advanceRequired: string;
  payAtCafe: string;
}

export interface CheckoutOptions {
  online: { keyId: string } | null;
  advancePercent: number;
  holdMinutes: number;
  cancellation: { cutoffMinutes: number; refundPercent: number };
  extensions: { allowed: boolean; maxMinutes: number; stepMinutes: number };
  loyalty: { balance: number; pointValue: string; pointsPer100: number; maxRedeemPercent: number };
  wallet: { balance: string };
}

export interface BookingSummary {
  id: string;
  bookingNumber: string;
  status: BookingStatus;
  startAt: string;
  endAt: string;
  durationMinutes: number;
  players: number;
  total: string;
  amountPaid: string;
  amountRefunded: string;
  holdExpiresAt: string | null;
  balanceDue: string;
  station: { name: string; consoleType: ConsoleType };
  branch: { name: string };
}

export interface BookingDetail extends BookingSummary {
  subtotal: string;
  discountTotal: string;
  couponDiscount: string;
  loyaltyDiscount: string;
  loyaltyPointsRedeemed: number;
  membershipDiscount: string;
  advanceRequired: string;
  netPaid: string;
  cancelReason: string | null;
  station: { id: string; name: string; code: string; consoleType: ConsoleType; images: string[] };
  branch: { name: string; addressLine1: string; city: string; phone: string | null; whatsapp: string | null; googleMapsUrl: string | null };
  coupon: { code: string } | null;
  payments: Array<{ id: string; method: string; provider: string; status: string; amount: string; amountRefunded: string; capturedAt: string | null; createdAt: string; purpose: string }>;
  refunds: Array<{ id: string; amount: string; status: string; reason: string; createdAt: string; processedAt: string | null }>;
  orders: Array<{ orderNumber: string; status: string; source: string; total: string; createdAt: string; orderItems: Array<{ nameSnapshot: string; quantity: number; lineTotal: string }> }>;
  breakdown: { session: QuoteResponse['session'] | null; food: QuoteResponse['food']; extensions: Array<{ minutes: number; amount: string; at: string }>; overtime: { minutes: number; amount: string; waived: boolean } | null };
  /** The session at the station (Phase 6): live time left while playing. */
  session: { status: 'ACTIVE' | 'PAUSED' | 'ENDED'; startedAt: string; scheduledEndAt: string; pausedAt: string | null; endedAt: string | null; serverTime: string; remainingSeconds: number } | null;
  invoices: Array<{ invoiceNumber: string; total: string; issuedAt: string; url: string }>;
  canOrderFood: boolean;
  cancellation: { allowed: boolean; refund: string; percent: number; beforeCutoff: boolean; cutoffMinutes: number };
  qrSvg: string | null;
}

export const STATUS_LABEL: Record<BookingStatus, string> = {
  HELD: 'On hold',
  PENDING_PAYMENT: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  CHECKED_IN: 'Checked in',
  IN_PROGRESS: 'Playing',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
  NO_SHOW: 'Missed',
};
export const statusTone = (s: BookingStatus) =>
  s === 'CONFIRMED' || s === 'CHECKED_IN' || s === 'IN_PROGRESS' ? 'bg-brand-3/15 text-brand-3' : s === 'HELD' || s === 'PENDING_PAYMENT' ? 'bg-warning/15 text-warning' : s === 'COMPLETED' ? 'bg-brand-2/15 text-brand-2' : 'bg-line/60 text-muted';

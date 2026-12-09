import { z } from 'zod';
import { CONSOLE_TYPES } from '@gcs/types';
import { cuidId, indianMobile, isoDate, money } from './primitives.js';

/** Booking, checkout, payment, coupon, wallet and loyalty request schemas (API + forms). */

const slotFields = {
  stationId: cuidId,
  date: isoDate,
  startMinute: z.coerce.number().int().min(0).max(1425).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  durationMinutes: z.coerce.number().int().min(15).max(1440).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  players: z.coerce.number().int().min(1).max(16).default(1),
};

/**
 * More sessions on the same setup and day in one booking request (one customer, several separate times, e.g.
 * 2–4 PM and 6–7 PM). Each window becomes its own booking; they must not overlap each other or the main window.
 */
export const extraWindowSchema = z.object({ startMinute: slotFields.startMinute, durationMinutes: slotFields.durationMinutes });
export const extraWindowsField = z.array(extraWindowSchema).max(5).default([]);
/** True when no two windows (main + extra) overlap. */
export function windowsDisjoint(ws: Array<{ startMinute: number; durationMinutes: number }>): boolean {
  const s = [...ws].sort((a, b) => a.startMinute - b.startMinute);
  return s.every((w, i) => i === 0 || s[i - 1]!.startMinute + s[i - 1]!.durationMinutes <= w.startMinute);
}

export const foodLineSchema = z.object({ menuItemId: cuidId, quantity: z.number().int().min(1).max(20) });

export const bookingQuoteSchema = z.object({
  ...slotFields,
  couponCode: z
    .string()
    .trim()
    .toUpperCase()
    .max(40)
    .optional()
    .transform((v) => v || undefined),
  redeemPoints: z.number().int().min(0).max(1_000_000).default(0),
  /** Pay for (part of) the session with the active membership's included hours. */
  useMembershipHours: z.boolean().default(false),
  food: z.array(foodLineSchema).max(20).default([]),
});
export type BookingQuoteInput = z.infer<typeof bookingQuoteSchema>;

/** Reserve = quote + hold. Same fields; the server recomputes everything. */
export const bookingCreateSchema = bookingQuoteSchema.extend({ notes: z.string().trim().max(500).optional() });
/** Several sessions on one setup in one go (see extraWindowSchema); all are held together or none. */
export const bookingBatchCreateSchema = bookingCreateSchema
  .extend({ extraWindows: extraWindowsField })
  .refine((v) => windowsDisjoint([v, ...v.extraWindows]), { message: 'The selected times overlap', path: ['extraWindows'] });
export type BookingBatchCreateInput = z.infer<typeof bookingBatchCreateSchema>;
export type BookingCreateInput = z.infer<typeof bookingCreateSchema>;

export const bookingPaySchema = z.object({
  method: z.enum(['ONLINE', 'WALLET']),
  /** Pay the full remaining balance instead of only the required advance. */
  payFull: z.boolean().default(false),
});

export const paymentVerifySchema = z.object({
  razorpay_order_id: z.string().trim().min(5).max(60),
  razorpay_payment_id: z.string().trim().min(5).max(60),
  razorpay_signature: z.string().trim().regex(/^[a-f0-9]{64}$/, 'Invalid signature'),
});

export const bookingCancelSchema = z.object({ reason: z.string().trim().max(500).optional() });

export const bookingExtendSchema = z.object({
  minutes: z.number().int().min(15).max(720).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  /** Only price and check the extension; nothing is booked. */
  preview: z.boolean().default(false),
});

/** Staff cancellation: the refund amount is chosen explicitly (0 … refundable). */
export const adminCancelSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  refundAmount: money.default('0.00'),
  refundTo: z.enum(['ORIGINAL', 'WALLET']).default('ORIGINAL'),
});

export const adminRefundSchema = z.object({
  paymentId: cuidId,
  amount: money,
  reason: z.string().trim().min(3).max(500),
  refundTo: z.enum(['ORIGINAL', 'WALLET']).default('ORIGINAL'),
});

/** Staff booking for a walk-in or phone customer; confirmed without online payment (paid at the cafe). */
export const adminBookingCreateSchema = z.object({
  ...slotFields,
  customerPhone: indianMobile,
  customerName: z.string().trim().min(2).max(120).optional(),
  couponCode: bookingQuoteSchema.shape.couponCode,
  useMembershipHours: z.boolean().default(false),
  notes: z.string().trim().max(500).optional(),
});

export const adminBookingListSchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(['HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW']).optional(),
  branchId: cuidId.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  source: z.enum(['ONLINE', 'ADMIN', 'POS']).optional(),
  /** Derived payment status (see @gcs/shared bookingPaymentStatus). */
  paymentStatus: z.enum(['UNPAID', 'PARTIALLY_PAID', 'PAID', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED']).optional(),
  stationId: cuidId.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const couponSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_-]{3,40}$/, 'Use 3–40 letters, digits, - or _'),
    description: z.string().trim().max(500).nullable().optional(),
    type: z.enum(['PERCENT', 'FLAT']),
    value: money,
    maxDiscount: money.nullable().optional(),
    minOrderAmount: money.nullable().optional(),
    scope: z.enum(['BOOKING', 'FOOD', 'ANY']).default('BOOKING'),
    firstBookingOnly: z.boolean().default(false),
    validFrom: z.string().datetime({ offset: true }).nullable().optional(),
    validTo: z.string().datetime({ offset: true }).nullable().optional(),
    usageLimit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    perUserLimit: z.number().int().min(1).max(1000).nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .refine((c) => c.type !== 'PERCENT' || Number(c.value) <= 100, { message: 'A percentage can be at most 100', path: ['value'] })
  .refine((c) => Number(c.value) > 0, { message: 'Must be more than 0', path: ['value'] })
  .refine((c) => !c.validFrom || !c.validTo || new Date(c.validTo) > new Date(c.validFrom), { message: 'End must be after start', path: ['validTo'] });
export type CouponInput = z.infer<typeof couponSchema>;

export const walletTopupSchema = z.object({ amount: money.refine((v) => Number(v) >= 50 && Number(v) <= 50_000, 'Top up between ₹50 and ₹50,000') });

export const walletAdjustSchema = z.object({
  direction: z.enum(['CREDIT', 'DEBIT']),
  amount: money.refine((v) => Number(v) > 0, 'Must be more than 0'),
  reason: z.string().trim().min(3).max(255),
});

export const loyaltyAdjustSchema = z.object({
  points: z.number().int().min(-1_000_000).max(1_000_000).refine((p) => p !== 0, 'Must not be 0'),
  reason: z.string().trim().min(3).max(255),
});

export const loyaltySettingsSchema = z.object({
  pointsPer100: z.number().int().min(0).max(100),
  pointValue: money.refine((v) => Number(v) > 0 && Number(v) <= 100, 'Between ₹0.01 and ₹100'),
});

export const consoleTypeFilter = z.enum(CONSOLE_TYPES);

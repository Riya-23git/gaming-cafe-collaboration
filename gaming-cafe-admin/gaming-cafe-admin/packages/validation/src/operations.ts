import { z } from 'zod';
import { cuidId, indianMobile, isoDate, money } from './primitives.js';
import { foodLineSchema } from './booking.js';

/** Counter operations: check-in, sessions, POS, kitchen, invoices, shifts and cash (Phase 6). */

const reason = (min = 3) => z.string().trim().min(min, 'Add a short reason').max(255);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined);

/** QR content is `GCS-BK:<token>`; staff can also type the booking number. */
export const checkInSchema = z
  .object({
    code: z.string().trim().max(120).optional(),
    bookingId: cuidId.optional(),
    startSession: z.boolean().default(true),
  })
  .refine((v) => v.code || v.bookingId, { message: 'Scan the QR code or enter the booking number', path: ['code'] });
export type CheckInInput = z.infer<typeof checkInSchema>;

export const sessionExtendSchema = z.object({
  minutes: z.coerce.number().int().min(15).max(480).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  preview: z.boolean().default(false),
});

export const sessionEndSchema = z.object({
  /** Waive billable overtime (needs a reason; audited). */
  waiveOvertime: z.boolean().default(false),
  reason: optionalText(255),
});

export const PAYMENT_METHODS = ['CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE'] as const;

export const tenderSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  amount: money.refine((v) => v !== '0.00', 'Amount must be more than 0'),
  /** UPI transaction id / card slip number (optional, printed on the receipt). */
  reference: optionalText(80),
  /** Cash handed over by the customer; change is computed (display only). */
  tendered: money.optional(),
});
export type TenderInput = z.infer<typeof tenderSchema>;

export const discountSchema = z
  .object({
    type: z.enum(['PERCENT', 'AMOUNT']),
    value: money,
    reason: reason(),
  })
  .refine((d) => d.type === 'AMOUNT' || Number(d.value) <= 100, { message: 'At most 100%', path: ['value'] });
export type DiscountInput = z.infer<typeof discountSchema>;

/** Walk-in customer: an existing customer id, or a phone (+ optional name) to find or register. */
export const posCustomerSchema = z.union([
  z.object({ userId: cuidId }),
  z.object({ phone: indianMobile, name: z.string().trim().min(1).max(120).optional() }),
]);

export const posSaleSchema = z
  .object({
    branchId: cuidId,
    customer: posCustomerSchema.nullable().default(null),
    session: z
      .object({
        stationId: cuidId,
        durationMinutes: z.coerce.number().int().min(15).max(720).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
        players: z.coerce.number().int().min(1).max(16).default(1),
      })
      .nullable()
      .default(null),
    food: z.array(foodLineSchema).max(40).default([]),
    discount: discountSchema.nullable().default(null),
    /** Empty = pay later (at the end of the session). */
    payments: z.array(tenderSchema).max(5).default([]),
    note: optionalText(500),
    preview: z.boolean().default(false),
  })
  .refine((v) => v.session || v.food.length, { message: 'Add a gaming session or food', path: ['food'] })
  .refine((v) => v.session || v.payments.length || v.preview, { message: 'Take payment for a food-only sale', path: ['payments'] })
  .refine((v) => !v.payments.some((p) => p.method === 'WALLET') || v.customer, { message: 'Wallet payments need a customer', path: ['payments'] });
export type PosSaleInput = z.infer<typeof posSaleSchema>;

export const collectPaymentSchema = z.object({
  payments: z.array(tenderSchema).min(1).max(5),
  discount: discountSchema.nullable().default(null),
});
export type CollectPaymentInput = z.infer<typeof collectPaymentSchema>;

export const addFoodSchema = z.object({
  food: z.array(foodLineSchema).min(1).max(40),
  note: optionalText(300),
});

export const orderActionSchema = z.object({
  action: z.enum(['CONFIRM', 'START', 'READY', 'SERVE', 'CANCEL']),
  reason: optionalText(255),
});

export const kitchenListSchema = z.object({ branchId: cuidId.optional() });

export const rescheduleSchema = z.object({
  stationId: cuidId,
  date: isoDate,
  startMinute: z.coerce.number().int().min(0).max(1425).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  durationMinutes: z.coerce.number().int().min(15).max(1440).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  preview: z.boolean().default(false),
  reason: optionalText(255),
});
export type RescheduleInput = z.infer<typeof rescheduleSchema>;

export const calendarQuerySchema = z.object({
  branchId: cuidId.optional(),
  from: isoDate,
  days: z.coerce.number().int().min(1).max(7).default(1),
});

export const floorLayoutSchema = z.object({
  positions: z.array(z.object({ stationId: cuidId, x: z.number().int().min(0).max(40), y: z.number().int().min(0).max(40) })).max(300),
});

export const stationStatusSchema = z.object({ status: z.enum(['ACTIVE', 'MAINTENANCE', 'OFFLINE']), reason: optionalText(255) });

export const invoiceIssueSchema = z.object({
  buyerName: optionalText(200),
  buyerGstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN')
    .optional(),
});

export const invoiceCancelSchema = z.object({ reason: reason() });
export const invoiceListSchema = z.object({ from: isoDate.optional(), to: isoDate.optional(), q: optionalText(60), page: z.coerce.number().int().min(1).default(1) });

export const shiftOpenSchema = z.object({ branchId: cuidId, openingCash: money, notes: optionalText(500) });
export const shiftCloseSchema = z.object({ countedCash: money, notes: optionalText(1000) });
export const cashMovementSchema = z.object({
  type: z.enum(['PAYOUT', 'DEPOSIT']),
  amount: money.refine((v) => v !== '0.00', 'Amount must be more than 0'),
  reason: reason(),
  /** Record a payout as a business expense too (e.g. bought milk). */
  expenseCategory: optionalText(80),
});
export const shiftListSchema = z.object({ from: isoDate.optional(), to: isoDate.optional(), staffId: cuidId.optional(), branchId: cuidId.optional() });

export const attendanceSchema = z.object({
  staffId: cuidId,
  branchId: cuidId,
  date: isoDate,
  status: z.enum(['PRESENT', 'ABSENT', 'LEAVE', 'HALF_DAY']),
  notes: optionalText(500),
});
export const attendanceListSchema = z.object({ from: isoDate, to: isoDate, branchId: cuidId.optional() });

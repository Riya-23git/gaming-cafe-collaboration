import { z } from 'zod';
import { hexColor, indianMobile, locale, slug } from './primitives.js';

export const bookingRulesSchema = z
  .object({
    slotIncrementMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
    holdMinutes: z.number().int().min(1).max(60),
    minBookingMinutes: z.number().int().min(15).max(1440),
    maxBookingMinutes: z.number().int().min(15).max(1440),
    maxAdvanceDays: z.number().int().min(0).max(365),
    advancePaymentPercent: z.number().int().min(0).max(100),
    cancellationCutoffMinutes: z.number().int().min(0).max(10080),
    cancellationRefundPercent: z.number().int().min(0).max(100),
    graceMinutes: z.number().int().min(0).max(120),
    allowExtensions: z.boolean(),
    maxExtensionMinutes: z.number().int().min(0).max(720),
  })
  .refine((r) => r.maxBookingMinutes >= r.minBookingMinutes, { message: 'Max duration must be ≥ min duration', path: ['maxBookingMinutes'] })
  .refine((r) => r.minBookingMinutes % r.slotIncrementMinutes === 0 && r.maxBookingMinutes % r.slotIncrementMinutes === 0, {
    message: 'Durations must be multiples of the slot increment',
    path: ['minBookingMinutes'],
  });

export const createTenantSchema = z.object({
  slug,
  name: z.string().trim().min(2).max(150),
  legalName: z.string().trim().max(200).optional(),
  ownerName: z.string().trim().min(2).max(120),
  ownerPhone: indianMobile,
  ownerEmail: z.string().trim().email().max(190),
  planCode: z.string().trim().min(2).max(40),
  timezone: z.string().default('Asia/Kolkata'),
  defaultLocale: locale.default('en'),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export const brandingSchema = z.object({
  primaryColor: hexColor,
  secondaryColor: hexColor,
  accentColor: hexColor,
  logoUrl: z.string().url().nullable(),
  faviconUrl: z.string().url().nullable(),
  headingFont: z.string().min(1).max(60),
  bodyFont: z.string().min(1).max(60),
});

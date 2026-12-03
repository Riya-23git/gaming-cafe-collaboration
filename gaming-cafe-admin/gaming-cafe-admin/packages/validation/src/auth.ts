import { z } from 'zod';
import { indianMobile, otpCode } from './primitives.js';

export const otpRequestSchema = z.object({
  phone: indianMobile,
  channel: z.enum(['WHATSAPP', 'EMAIL']).default('WHATSAPP'),
});

export const otpVerifySchema = z.object({
  requestId: z.string().min(10).max(40),
  phone: indianMobile,
  code: otpCode,
  /** Referral code of the friend who invited a NEW customer (ignored for existing accounts). */
  referralCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,16}$/).optional().catch(undefined),
});

/** Customer sign-in without OTP: name + mobile number (the cafe chose this; there is no code check). */
export const customerQuickLoginSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name').max(120),
  phone: indianMobile,
  referralCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,16}$/).optional().catch(undefined),
});

export const totpCodeSchema =z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app') });

export const mfaVerifySchema = totpCodeSchema.extend({ mfaToken: z.string().min(20).max(2000) });

export const platformOtpRequestSchema = z.object({ email: z.string().trim().toLowerCase().email().max(190) });

export const platformOtpVerifySchema = platformOtpRequestSchema.extend({
  requestId: z.string().min(10).max(40),
  code: otpCode,
});

export const emailUpdateSchema = z.object({ email: z.string().trim().toLowerCase().email().max(190) });
export const emailVerifySchema = z.object({ requestId: z.string().min(10).max(40), code: otpCode });

export const profileUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  locale: z.enum(['en', 'ta']).optional(),
  whatsappOptIn: z.boolean().optional(),
  marketingConsent: z.boolean().optional(),
  /** For birthday offers; not in the future and at least 5 years ago. */
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((d) => d <= new Date(Date.now() - 5 * 365 * 86_400_000).toISOString().slice(0, 10) && d >= '1920-01-01', 'Enter a valid date of birth')
    .nullable()
    .optional(),
});

import { z } from 'zod';
import { growthSettingsSchema } from './growth.js';
import { indianMobile, money, slug, updateSchemaOf } from './primitives.js';
import { bookingRulesSchema } from './tenant.js';
import { loyaltySettingsSchema } from './booking.js';

export const PLAN_FEATURES = [
  'onlineBooking',
  'pos',
  'whatsappNotifications',
  'foodOrdering',
  'tournaments',
  'memberships',
  'customDomain',
  'advancedReports',
  'marketingCampaigns',
  'prioritySupport',
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const planSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Use letters, numbers and underscores'),
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  monthlyPrice: money,
  annualPrice: money,
  trialDays: z.number().int().min(0).max(90),
  maxBranches: z.number().int().min(1).max(10_000),
  maxStations: z.number().int().min(1).max(100_000),
  maxStaff: z.number().int().min(1).max(100_000),
  maxCustomers: z.number().int().min(1).max(100_000_000),
  storageLimitMb: z.number().int().min(10).max(10_000_000),
  features: z.partialRecord(z.enum(PLAN_FEATURES), z.boolean()),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  /** Razorpay Subscriptions plan ids (created in the platform's Razorpay dashboard), for online SaaS billing. */
  razorpayPlanIdMonthly: z.string().trim().regex(/^plan_[A-Za-z0-9]{6,40}$/, 'Looks like plan_XXXXXXXX').nullable().optional().or(z.literal('').transform(() => null)),
  razorpayPlanIdAnnual: z.string().trim().regex(/^plan_[A-Za-z0-9]{6,40}$/, 'Looks like plan_XXXXXXXX').nullable().optional().or(z.literal('').transform(() => null)),
});
export type PlanInput = z.infer<typeof planSchema>;
export const planUpdateSchema = updateSchemaOf(planSchema.omit({ code: true }));

export const tenantSignupSchema = z.object({
  cafeName: z.string().trim().min(2).max(150),
  slug,
  city: z.string().trim().min(2).max(80),
  ownerName: z.string().trim().min(2).max(120),
  ownerPhone: indianMobile,
  ownerEmail: z.string().trim().toLowerCase().email().max(190),
  planCode: z.string().trim().toUpperCase().min(2).max(40),
  acceptTerms: z.literal(true, { message: 'You must accept the terms' }),
});
export type TenantSignupInput = z.infer<typeof tenantSignupSchema>;

export const platformCreateTenantSchema = tenantSignupSchema.omit({ acceptTerms: true }).extend({
  activateImmediately: z.boolean().default(false),
});

export const suspendTenantSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export const extendTrialSchema = z.object({ days: z.number().int().min(1).max(90) });
export const changePlanSchema = z.object({ planCode: z.string().trim().toUpperCase().min(2).max(40), billingCycle: z.enum(['MONTHLY', 'ANNUAL']).default('MONTHLY') });

export const tenantListQuery = z.object({
  status: z.enum(['PENDING', 'TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED']).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/** Counter operations & tax (Phase 6). Prices are GST-inclusive; these rates are used to extract tax on invoices. */
export const operationsSettingsSchema = z.object({
  gamingGstRatePercent: z.coerce.number().refine((v) => [0, 5, 12, 18, 28, 40].includes(v), 'Use a GST slab: 0, 5, 12, 18, 28 or 40'),
  gamingSacCode: z.string().trim().regex(/^\d{4,8}$/, '4–8 digit SAC code'),
  foodSacCode: z.string().trim().regex(/^\d{4,8}$/, '4–8 digit SAC/HSN code'),
  allowSessionPause: z.boolean(),
  maxPauseMinutes: z.coerce.number().int().min(0).max(240),
  overtimeGraceMinutes: z.coerce.number().int().min(0).max(30),
  autoNoShow: z.boolean(),
  staffDiscountLimitPercent: z.coerce.number().int().min(0).max(100),
  /** Minutes after the shift start before a check-in counts as late (optional for older clients). */
  attendanceGraceMinutes: z.coerce.number().int().min(0).max(240).optional(),
});
export type OperationsSettingsInput = z.infer<typeof operationsSettingsSchema>;

export const tenantSettingsSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    legalName: z.string().trim().max(200).nullable(),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN')
      .nullable(),
    defaultLocale: z.enum(['en', 'ta']),
    supportedLocales: z.array(z.enum(['en', 'ta'])).min(1),
    booking: bookingRulesSchema,
    loyalty: loyaltySettingsSchema.optional(),
    operations: operationsSettingsSchema.optional(),
    growth: growthSettingsSchema.optional(),
  })
  .refine((v) => v.supportedLocales.includes(v.defaultLocale), { message: 'Default language must be enabled', path: ['defaultLocale'] });
export type TenantSettingsInput = z.infer<typeof tenantSettingsSchema>;

export const whatsappIntegrationSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, 'Numeric phone number ID from Meta'),
  businessAccountId: z.string().trim().regex(/^\d{5,30}$/, 'Numeric WhatsApp Business Account ID'),
  templateLanguage: z.string().trim().min(2).max(10).default('en'),
  accessToken: z.string().trim().min(20).max(1000).optional(),
  /** Meta app secret: verifies the delivery-status webhook signature. */
  appSecret: z.string().trim().min(16).max(200).optional(),
  /** Any random string you also type into the Meta webhook settings. */
  webhookVerifyToken: z.string().trim().min(12).max(200).optional(),
});

export const razorpayIntegrationSchema = z.object({
  keyId: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{8,32}$/, 'Razorpay key id looks like rzp_live_…'),
  keySecret: z.string().trim().min(10).max(200).optional(),
  webhookSecret: z.string().trim().min(8).max(200).optional(),
});

import { z } from 'zod';
import { CONSOLE_TYPES } from '@gcs/types';
import { cuidId, isoDate, updateSchemaOf } from './primitives.js';

/** Phase 7: memberships, tournaments, referrals, waitlist, marketing, reports, domains, SaaS billing. */

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined);

export const referralCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,16}$/, 'Invalid referral code');

export const membershipPurchaseSchema = z.object({ planId: cuidId, method: z.enum(['ONLINE', 'WALLET']).default('ONLINE'), passKey: z.string().trim().max(40).transform((v) => v.toUpperCase()).optional() });
export const adminMembershipSaleSchema = z.object({ planId: cuidId, method: z.enum(['CASH', 'UPI', 'CARD', 'WALLET']), reference: optionalText(80), passKey: z.string().trim().max(40).transform((v) => v.toUpperCase()).optional() });

export const tournamentRegisterSchema = z
  .object({
    gamerTag: z.string().trim().min(2, 'Enter your gamer tag').max(40),
    teamName: optionalText(80),
    teamMembers: z.array(z.object({ name: z.string().trim().min(1).max(80), gamerTag: optionalText(40) })).max(15).default([]),
    method: z.enum(['ONLINE', 'WALLET']).default('ONLINE'),
  });
export type TournamentRegisterInput = z.infer<typeof tournamentRegisterSchema>;
export const adminRegistrationCancelSchema = z.object({ reason: z.string().trim().min(3).max(255), refund: z.boolean().default(true) });

export const waitlistJoinSchema = z
  .object({
    branchId: cuidId.optional(),
    stationId: cuidId.optional(),
    consoleType: z.enum(CONSOLE_TYPES).optional(),
    date: isoDate,
    startMinute: z.coerce.number().int().min(0).max(1425),
    durationMinutes: z.coerce.number().int().min(15).max(720),
    players: z.coerce.number().int().min(1).max(16).default(1),
  })
  .refine((v) => v.stationId || v.consoleType, { message: 'Choose a station or a console type', path: ['consoleType'] });
export type WaitlistJoinInput = z.infer<typeof waitlistJoinSchema>;

export const CAMPAIGN_SEGMENTS = ['ALL_CONSENTED', 'INACTIVE', 'ACTIVE_RECENTLY', 'MEMBERS', 'BIRTHDAY_MONTH'] as const;
export const campaignSchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    templateKey: z.string().trim().regex(/^[a-z0-9_]{2,80}$/, 'Template name: lowercase letters, digits and _'),
    params: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
    segment: z.enum(CAMPAIGN_SEGMENTS),
    segmentDays: z.coerce.number().int().min(1).max(365).optional(),
    scheduledAt: z.coerce.date().optional(),
  })
  .refine((v) => !['INACTIVE', 'ACTIVE_RECENTLY'].includes(v.segment) || v.segmentDays, { message: 'How many days?', path: ['segmentDays'] });
export type CampaignInput = z.infer<typeof campaignSchema>;

export const growthSettingsSchema = z.object({
  referralReferrerPoints: z.coerce.number().int().min(0).max(100_000),
  referralRefereePoints: z.coerce.number().int().min(0).max(100_000),
  birthdayOfferPercent: z.coerce.number().int().min(0).max(100),
  birthdayOfferValidDays: z.coerce.number().int().min(1).max(60),
});
export type GrowthSettingsInput = z.infer<typeof growthSettingsSchema>;

export const reportQuerySchema = z
  .object({
    from: isoDate,
    to: isoDate,
    compare: z.enum(['none', 'previous', 'last_year']).default('previous'),
    groupBy: z.enum(['day', 'week', 'month']).default('day'),
    branchId: cuidId.optional(),
    format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
  })
  .refine((v) => v.from <= v.to, { message: 'The end date is before the start date', path: ['to'] });
export type ReportQuery = z.infer<typeof reportQuerySchema>;

export const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter a domain like www.mycafe.in');
export const domainAddSchema = z.object({ hostname: hostnameSchema });

export const billingCheckoutSchema = z.object({ planCode: z.string().trim().min(2).max(40), cycle: z.enum(['MONTHLY', 'ANNUAL']) });
export const billingChangeSchema = z.object({ planCode: z.string().trim().min(2).max(40), cycle: z.enum(['MONTHLY', 'ANNUAL']), when: z.enum(['now', 'cycle_end']).default('cycle_end') });
export const impersonateSchema = z.object({ reason: z.string().trim().min(10, 'Explain why (at least 10 characters)').max(255) });
export const platformAdminCreateSchema = z.object({ email: z.string().trim().toLowerCase().email().max(190), name: z.string().trim().min(2).max(120), roleId: cuidId });

export const messageTemplateSchema = z.object({
  key: z.string().trim().regex(/^[a-z0-9_]{2,80}$/, 'lowercase letters, digits and _'),
  category: z.enum(['UTILITY', 'MARKETING']),
  locale: z.enum(['en', 'ta']).default('en'),
  body: z.string().trim().min(5).max(1024),
  providerTemplateName: z.string().trim().regex(/^[a-z0-9_]{1,120}$/).optional(),
  isActive: z.boolean().default(true),
});
export const messageTemplateUpdateSchema = updateSchemaOf(messageTemplateSchema.omit({ key: true, locale: true }));

export const customerListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  segment: z.enum(['all', 'members', 'inactive', 'birthday_month', 'consented', 'blocked']).default('all'),
  inactiveDays: z.coerce.number().int().min(1).max(365).default(30),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  format: z.enum(['json', 'csv']).default('json'),
});

import { z } from 'zod';
import { CONSOLE_TYPES } from '@gcs/types';
import { cuidId, indianMobile, isoDate, money, slug } from './primitives.js';

/** Schemas for website-facing content (gallery, blog, tournaments, events, memberships, reviews) and public forms. */
const imageUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => /^\/api\/files\/tenants\/(?!.*\.\.)[A-Za-z0-9/_.-]+$/.test(u) || /^https:\/\/[^\s"'<>]+$/.test(u), 'Use an uploaded image or an https URL');
const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));
const dateTime = z.string().datetime({ offset: true });

export const galleryItemSchema = z.object({
  category: z.enum(['INTERIOR', 'STATIONS', 'TOURNAMENTS', 'EVENTS', 'CUSTOMERS']),
  title: nullableText(150),
  altText: z.string().trim().min(3, 'Describe the photo for screen readers').max(200),
  imageUrl,
  branchId: cuidId.nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  isPublished: z.boolean().default(true),
});

export const blogPostSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    slug,
    locale: z.enum(['en', 'ta']).default('en'),
    excerpt: nullableText(500),
    content: z.string().trim().min(20).max(100_000),
    coverImageUrl: imageUrl.nullable().optional(),
    category: nullableText(80),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
    authorName: z.string().trim().min(2).max(120),
    status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']),
    seoTitle: nullableText(200),
    seoDescription: nullableText(320),
  });
export type BlogPostInput = z.infer<typeof blogPostSchema>;

export const tournamentSchema = z
  .object({
    title: z.string().trim().min(3).max(150),
    slug,
    gameId: cuidId.nullable().optional(),
    branchId: cuidId.nullable().optional(),
    bannerUrl: imageUrl.nullable().optional(),
    description: nullableText(5000),
    rules: nullableText(20_000),
    format: z.enum(['SOLO', 'TEAM']),
    teamSize: z.number().int().min(1).max(10),
    entryFee: money,
    prizeInfo: z.object({ summary: z.string().trim().max(300), places: z.array(z.object({ place: z.string().trim().max(30), prize: z.string().trim().max(120) })).max(10) }),
    maxSlots: z.number().int().min(2).max(1024),
    registrationOpensAt: dateTime.nullable().optional(),
    registrationClosesAt: dateTime,
    startsAt: dateTime,
    endsAt: dateTime.nullable().optional(),
    status: z.enum(['DRAFT', 'PUBLISHED', 'REGISTRATION_CLOSED', 'ONGOING', 'COMPLETED', 'CANCELLED']),
  })
  .refine((t) => t.format === 'SOLO' || t.teamSize >= 2, { message: 'Teams need at least 2 players', path: ['teamSize'] })
  .refine((t) => new Date(t.registrationClosesAt) <= new Date(t.startsAt), { message: 'Registration must close before the start', path: ['registrationClosesAt'] })
  .refine((t) => !t.endsAt || new Date(t.endsAt) > new Date(t.startsAt), { message: 'End must be after start', path: ['endsAt'] });
export type TournamentInput = z.infer<typeof tournamentSchema>;

export const eventPackageSchema = z
  .object({
    type: z.enum(['BIRTHDAY', 'CORPORATE', 'GROUP', 'PRIVATE', 'EDUCATION']),
    title: z.string().trim().min(3).max(150),
    slug,
    description: nullableText(4000),
    priceFrom: money,
    inclusions: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
    gallery: z.array(imageUrl).max(8).default([]),
    minGuests: z.number().int().min(1).max(1000).nullable().optional(),
    maxGuests: z.number().int().min(1).max(1000).nullable().optional(),
    durationMinutes: z.number().int().min(30).max(1440).nullable().optional(),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
  })
  .refine((e) => e.minGuests == null || e.maxGuests == null || e.maxGuests >= e.minGuests, { message: 'Max guests must be ≥ min guests', path: ['maxGuests'] });

export const enquirySchema = z.object({
  eventPackageId: cuidId.nullable().optional(),
  branchId: cuidId.nullable().optional(),
  name: z.string().trim().min(2).max(120),
  phone: indianMobile,
  email: z.string().trim().toLowerCase().email().max(190).nullable().optional().or(z.literal('').transform(() => null)),
  preferredDate: isoDate.nullable().optional().or(z.literal('').transform(() => null)),
  guests: z.number().int().min(1).max(1000).nullable().optional(),
  message: nullableText(2000),
  /** Honeypot: real people never fill this hidden field. */
  website: z.string().max(0, 'Spam detected').optional(),
});

export const enquiryStatusSchema = z.object({ status: z.enum(['NEW', 'CONTACTED', 'CONVERTED', 'CLOSED']) });

export const membershipPlanSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: nullableText(1000),
  price: money,
  durationDays: z.number().int().min(1).max(730),
  discountPercent: z.number().min(0).max(100),
  includedHours: z.number().min(0).max(1000),
  benefits: z.array(z.string().trim().min(1).max(160)).max(15).default([]),
  terms: nullableText(10_000),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  /** Game pass: prepaid play hours sold as an offer, with one pass key for everyone that unlocks passKeyPrice. */
  isGamePass: z.boolean().default(false),
  /** false = not shown on the customer website (still sold at the counter). */
  showOnSite: z.boolean().default(true),
  /** Picture shown with the pass on the customer website. */
  imageUrl: imageUrl.nullish().or(z.literal('').transform(() => null)).transform((v) => v ?? null),
  passKey: z
    .string()
    .trim()
    .max(40)
    .regex(/^[A-Za-z0-9_-]*$/, "Use letters, numbers, - or _ only")
    .transform((v) => (v ? v.toUpperCase() : null))
    .nullish()
    .transform((v) => v ?? null),
  passKeyPrice: money.nullish().transform((v) => v ?? null),
}).refine((v) => !v.passKey || v.passKeyPrice !== null, { path: ["passKeyPrice"], message: "Enter the price with the pass key" })
  .refine((v) => v.passKeyPrice === null || Number(v.passKeyPrice) < Number(v.price), { path: ["passKeyPrice"], message: "Price with the pass key must be less than the normal price" });

/** "Use game pass" on the customer website: the visitor leaves a name and mobile number for the cafe to call back. */
export const gamePassRequestSchema = z.object({
  planId: cuidId,
  name: z.string().trim().min(2, 'Enter your name').max(120),
  phone: indianMobile,
  /** Honeypot: real people never fill this hidden field. */
  website: z.string().max(0, 'Spam detected').optional(),
});

export const reviewCreateSchema = z.object({
  bookingId: cuidId,
  rating: z.number().int().min(1).max(5),
  comment: nullableText(2000),
});
export const reviewModerateSchema = z.object({ status: z.enum(['PUBLISHED', 'REJECTED']) });

export const availabilityQuerySchema = z.object({
  branchId: cuidId.optional(),
  date: isoDate,
  startMinute: z.coerce.number().int().min(0).max(1425).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  durationMinutes: z.coerce.number().int().min(15).max(1440).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  players: z.coerce.number().int().min(1).max(16).default(1),
  consoleType: z.enum(CONSOLE_TYPES).optional(),
});
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;

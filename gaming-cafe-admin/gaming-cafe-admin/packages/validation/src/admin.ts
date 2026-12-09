import { z } from 'zod';
import { CONSOLE_TYPES } from '@gcs/types';
import { cuidId, indianMobile, isoDate, money, slug, updateSchemaOf } from './primitives.js';

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));
/** Uploaded images are served from /api/files/… (local driver) or the CDN (https). */
const imageUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => /^\/api\/files\/tenants\/(?!.*\.\.)[A-Za-z0-9/_.-]+$/.test(u) || /^https:\/\/[^\s"'<>]+$/.test(u), 'Use an uploaded image or an https URL');
/** Uploaded clip (MP4/WebM under /api/files/…) or an https link. */
const videoUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => /^\/api\/files\/tenants\/(?!.*\.\.)[A-Za-z0-9/_.-]+\.(mp4|webm)$/.test(u) || /^https:\/\/[^\s"'<>]+$/.test(u), 'Use an uploaded video or an https URL');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24h)');

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const openingHoursSchema = z.record(
  z.enum(DAYS),
  z.array(z.object({ open: hhmm, close: z.union([hhmm, z.literal('24:00')]) })).max(3),
);

export const branchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug,
  addressLine1: z.string().trim().min(3).max(200),
  addressLine2: nullableText(200),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  postalCode: z.string().trim().regex(/^\d{6}$/, '6-digit PIN code'),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  phone: indianMobile.nullable().optional(),
  whatsapp: indianMobile.nullable().optional(),
  email: z.string().trim().email().max(190).nullable().optional(),
  googleMapsUrl: z.string().trim().url().max(500).nullable().optional(),
  gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN').nullable().optional(),
  upiVpa: z.string().trim().regex(/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,64}$/, 'Enter a UPI ID like cafe@okaxis').max(100).nullable().optional(),
  openingHours: openingHoursSchema,
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export type BranchInput = z.infer<typeof branchSchema>;

export const stationSchema = z.object({
  branchId: cuidId,
  name: z.string().trim().min(1).max(80),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,20}$/, 'Letters, numbers and dashes'),
  consoleType: z.enum(CONSOLE_TYPES),
  consoleGeneration: nullableText(40),
  screenSizeInches: z.number().min(5).max(200).nullable().optional(),
  screenType: nullableText(60),
  maxPlayers: z.number().int().min(1).max(16),
  controllerCount: z.number().int().min(0).max(16),
  features: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  specifications: z.record(z.string().max(60), z.string().max(200)).default({}),
  images: z.array(imageUrl).max(10).default([]),
  videoUrl: videoUrl.nullable().optional(),
  /** Setup description shown to customers on the booking page (optional). */
  description: nullableText(1000),
  basePricePerHour: money,
  isActive: z.boolean().default(true),
  floorX: z.number().int().min(0).max(100).nullable().optional(),
  floorY: z.number().int().min(0).max(100).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export type StationInput = z.infer<typeof stationSchema>;

export const maintenanceStartSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
  notes: nullableText(2000),
});

export const stationGamesSchema = z.object({ gameIds: z.array(cuidId).max(500) });

export const GAME_GENRES = ['ACTION', 'ADVENTURE', 'RACING', 'SPORTS', 'FIGHTING', 'MULTIPLAYER', 'SIMULATION', 'SHOOTING', 'OTHER'] as const;
export const gameSchema = z
  .object({
    title: z.string().trim().min(1).max(150),
    slug,
    genre: z.enum(GAME_GENRES),
    supportedConsoles: z.array(z.enum(CONSOLE_TYPES)).min(1),
    coverImageUrl: imageUrl.nullable().optional(),
    videoUrl: videoUrl.nullable().optional(),
    description: nullableText(4000),
    minPlayers: z.number().int().min(1).max(64),
    maxPlayers: z.number().int().min(1).max(64),
    ageRating: nullableText(10),
    isMultiplayer: z.boolean().default(false),
    isFeatured: z.boolean().default(false),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
    stationIds: z.array(cuidId).max(500).optional(),
  })
  .refine((g) => g.maxPlayers >= g.minPlayers, { message: 'Max players must be ≥ min players', path: ['maxPlayers'] });
export type GameInput = z.infer<typeof gameSchema>;

const minuteOfDay = z.number().int().min(0).max(1440);
export const pricingRuleSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    branchId: cuidId.nullable().optional(),
    stationId: cuidId.nullable().optional(),
    consoleType: z.enum(CONSOLE_TYPES).nullable().optional(),
    dayType: z.enum(['ANY', 'WEEKDAY', 'WEEKEND', 'HOLIDAY']),
    startMinute: minuteOfDay,
    endMinute: minuteOfDay,
    minPlayers: z.number().int().min(1).max(16).nullable().optional(),
    maxPlayers: z.number().int().min(1).max(16).nullable().optional(),
    pricePerHour: money,
    extraPlayerPerHour: money.nullable().optional(),
    priority: z.number().int().min(0).max(1000).default(0),
    validFrom: z.string().datetime({ offset: true }).nullable().optional(),
    validTo: z.string().datetime({ offset: true }).nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .refine((r) => r.endMinute > r.startMinute, { message: 'End must be after start', path: ['endMinute'] })
  .refine((r) => r.minPlayers == null || r.maxPlayers == null || r.maxPlayers >= r.minPlayers, { message: 'Max players must be ≥ min players', path: ['maxPlayers'] })
  .refine((r) => !r.validFrom || !r.validTo || r.validTo > r.validFrom, { message: 'Valid-to must be after valid-from', path: ['validTo'] });
export type PricingRuleFormInput = z.infer<typeof pricingRuleSchema>;

export const pricePreviewSchema = z.object({
  stationId: cuidId,
  date: isoDate,
  startMinute: z.number().int().min(0).max(1425).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  durationMinutes: z.number().int().min(15).max(1440).refine((m) => m % 15 === 0, 'Use 15-minute steps'),
  players: z.number().int().min(1).max(16).default(1),
});

export const holidaySchema = z.object({ date: isoDate, name: z.string().trim().min(2).max(120), branchId: cuidId.nullable().optional() });

export const menuCategorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug,
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});

export const menuItemSchema = z.object({
  categoryId: cuidId,
  name: z.string().trim().min(2).max(120),
  description: nullableText(500),
  imageUrl: imageUrl.nullable().optional(),
  price: money,
  costPrice: money.nullable().optional(),
  taxRatePercent: z.number().min(0).max(28),
  isVeg: z.boolean(),
  isAvailable: z.boolean().default(true),
  trackInventory: z.boolean().default(false),
  lowStockThreshold: z.number().int().min(0).max(100_000).default(0),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});
export type MenuItemInput = z.infer<typeof menuItemSchema>;

export const stockAdjustmentSchema = z
  .object({
    type: z.enum(['PURCHASE', 'ADJUSTMENT', 'WASTAGE', 'RETURN']),
    quantity: z.number().int().refine((q) => q !== 0, 'Quantity cannot be zero').refine((q) => Math.abs(q) <= 100_000, 'Too large'),
    unitCost: money.nullable().optional(),
    reason: z.string().trim().min(2).max(255),
  })
  .refine((a) => (a.type === 'PURCHASE' || a.type === 'RETURN' ? a.quantity > 0 : true), { message: 'Purchases and returns add stock (positive quantity)', path: ['quantity'] })
  .refine((a) => (a.type === 'WASTAGE' ? a.quantity < 0 : true), { message: 'Wastage removes stock (negative quantity)', path: ['quantity'] });

export const permissionOverridesSchema = z.object({ grant: z.array(z.string().max(40)).max(50).default([]), revoke: z.array(z.string().max(40)).max(50).default([]) });

export const staffCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: indianMobile,
  role: z.enum(['OWNER', 'MANAGER', 'RECEPTIONIST', 'GAMING_STAFF', 'STAFF']),
  employeeCode: nullableText(30),
  recoveryEmail: z.string().trim().toLowerCase().email().max(190).nullable().optional(),
  allBranches: z.boolean().default(true),
  branchIds: z.array(cuidId).max(100).default([]),
  permissions: permissionOverridesSchema.default({ grant: [], revoke: [] }),
  salary: money.nullable().optional(),
  joiningDate: isoDate.nullable().optional(),
  /** Usual shift start, HH:MM local time; check-ins after it (plus the grace period) count as late. */
  shiftStartTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
    .nullable()
    .optional(),
});
export const staffUpdateSchema = updateSchemaOf(staffCreateSchema.omit({ phone: true })).extend({ isActive: z.boolean().optional() });

export const customerUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).nullable().optional(),
  dateOfBirth: isoDate.nullable().optional(),
  crmNotes: z.string().trim().max(5000).nullable().optional(),
});
export const customerBlockSchema = z.object({ blocked: z.boolean(), reason: z.string().trim().max(500).optional() });

export const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  includeInactive: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

/**
 * Domain enums shared by frontends and backend. These mirror the Prisma enums;
 * a unit test in backend/api asserts they stay in sync with the generated client.
 */
export const TENANT_STATUSES = ['PENDING', 'TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export const CONSOLE_TYPES = ['PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM'] as const;
export type ConsoleType = (typeof CONSOLE_TYPES)[number];

export const BOOKING_STATUSES = [
  'HELD',
  'PENDING_PAYMENT',
  'CONFIRMED',
  'CHECKED_IN',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
  'NO_SHOW',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'CREATED',
  'PENDING',
  'AUTHORIZED',
  'CAPTURED',
  'FAILED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = ['CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE', 'BANK_TRANSFER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const STAFF_ROLES = ['OWNER', 'MANAGER', 'STAFF', 'RECEPTIONIST', 'GAMING_STAFF'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const ACTOR_TYPES = ['CUSTOMER', 'STAFF', 'PLATFORM_ADMIN', 'SYSTEM', 'WEBHOOK'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Public, non-secret tenant info the customer website needs to render. */
export interface PublicTenantInfo {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  timezone: string;
  currency: string;
  defaultLocale: string;
  supportedLocales: string[];
  booking: {
    slotIncrementMinutes: number;
    minBookingMinutes: number;
    maxBookingMinutes: number;
    maxAdvanceDays: number;
  };
  /** Plan features that change what customers can do online. */
  features?: { memberships: boolean; tournaments: boolean };
}

export interface PublicBranchSummary {
  id: string;
  slug: string;
  name: string;
  city: string;
  addressLine1: string;
  phone: string | null;
  whatsapp: string | null;
}

export interface BrandingContent {
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  headingFont: string;
  bodyFont: string;
}

export interface PublicSiteBootstrap {
  tenant: PublicTenantInfo;
  branding: BrandingContent | null;
  branches: PublicBranchSummary[];
  content: Record<string, unknown>;
  /** True when the section has at least one public record (navigation hides empty sections). */
  sections: Record<'tournaments' | 'events' | 'gallery' | 'blog' | 'menu' | 'memberships' | 'reviews' | 'games', boolean>;
}

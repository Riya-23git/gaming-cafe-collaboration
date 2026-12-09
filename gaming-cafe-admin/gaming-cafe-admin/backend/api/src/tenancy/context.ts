import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal, TenantStatus } from '@gcs/types';
import { AppError } from '../lib/errors.js';

/** Snapshot of the resolved tenant, loaded once per request (cached in Redis). */
export interface TenantSnapshot {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  timezone: string;
  currency: string;
  defaultLocale: string;
  supportedLocales: string[];
  planId: string | null;
  trialEndsAt: string | null;
  /** Suspended because the SaaS subscription lapsed (owner can still sign in and pay). */
  suspendedForBilling: boolean;
  plan: {
    code: string;
    features: Record<string, boolean>;
    limits: { maxBranches: number; maxStations: number; maxStaff: number; maxCustomers: number; storageLimitMb: number };
  } | null;
  booking: {
    slotIncrementMinutes: number;
    holdMinutes: number;
    minBookingMinutes: number;
    maxBookingMinutes: number;
    maxAdvanceDays: number;
    advancePaymentPercent: number;
    cancellationCutoffMinutes: number;
    cancellationRefundPercent: number;
    graceMinutes: number;
    allowExtensions: boolean;
    maxExtensionMinutes: number;
  };
  loyalty: { pointsPer100: number; pointValue: string };
  /** Counter operations & tax (Phase 6). Prices are GST-inclusive. */
  operations: {
    gstin: string | null;
    legalName: string | null;
    gamingGstRatePercent: string;
    gamingSacCode: string;
    foodSacCode: string;
    allowSessionPause: boolean;
    maxPauseMinutes: number;
    overtimeGraceMinutes: number;
    autoNoShow: boolean;
    staffDiscountLimitPercent: number;
    attendanceGraceMinutes: number;
  };
  /** Referral rewards and birthday offers (Phase 7). 0 = off. */
  growth: { referrerPoints: number; refereePoints: number; birthdayOfferPercent: number; birthdayOfferValidDays: number };
}

/** Explicit, audited grant to use the platform (cross-tenant) data path. */
export interface PlatformAccess {
  actor: { type: 'PLATFORM_ADMIN'; adminId: string } | { type: 'SYSTEM'; job: string };
  reason: string;
}

export interface RequestContext {
  requestId: string;
  tenant?: TenantSnapshot;
  principal: Principal;
  platformAccess?: PlatformAccess;
  /** The cafe's trial ended or its subscription lapsed: only sign-in and billing endpoints are served. */
  billingLocked?: boolean;
  ip?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function';
}

/**
 * Runs `fn` inside `ctx`. Prisma queries are LAZY thenables: they execute when `.then` is called.
 * If a caller returned an un-awaited query and awaited it after leaving the context, it would run
 * without a tenant (and be rejected). So thenables are awaited *inside* the context here.
 */
export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, () => {
    const result = fn();
    if (isThenable(result)) return (async () => await result)() as T;
    return result;
  });
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

export function requireContext(): RequestContext {
  const ctx = storage.getStore();
  if (!ctx) throw new AppError('TENANT_CONTEXT_MISSING', 'No request context is active');
  return ctx;
}

/** Throws if the current async context has no tenant. Every tenant operation goes through this. */
export function requireTenant(): TenantSnapshot {
  const tenant = storage.getStore()?.tenant;
  if (!tenant) throw new AppError('TENANT_CONTEXT_MISSING', 'Tenant context is required for this operation');
  return tenant;
}

export function requireTenantId(): string {
  return requireTenant().id;
}

/**
 * Run a function as a specific tenant outside an HTTP request (queue workers, schedulers, tests).
 * The tenant snapshot must come from the resolver — never from user input.
 */
export function runAsTenant<T>(tenant: TenantSnapshot, fn: () => T, requestId = `job-${Date.now()}`): T {
  return runWithContext({ requestId, tenant, principal: { kind: 'anonymous' } }, fn);
}

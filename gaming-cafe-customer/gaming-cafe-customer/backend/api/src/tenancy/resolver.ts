import { classifyHost, type HostClassification } from '@gcs/shared';
import type { TenantStatus } from '@gcs/types';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { basePrisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import type { TenantSnapshot } from './context.js';
import { platformKey } from './keys.js';

/**
 * Hostname → tenant resolution.
 *   1. Validate & classify the hostname (subdomain of PLATFORM_DOMAIN, or custom domain).
 *   2. Resolve: subdomain → tenants.slug ; custom domain → tenant_domains (VERIFIED only).
 *   3. Load the tenant snapshot (status, settings), cached in Redis for TENANT_CACHE_TTL_SECONDS.
 * Redis is an optimisation only: on Redis failure we fall back to the database.
 */
const NEGATIVE = '__none__';

type TenantRow = NonNullable<Awaited<ReturnType<typeof loadTenantRow>>>;

function loadTenantRow(where: { id: string } | { slug: string }) {
  return basePrisma().tenant.findUnique({ where, include: { plan: true } });
}

function toSnapshot(t: TenantRow): TenantSnapshot {
  return {
    id: t.id,
    slug: t.slug,
    name: t.name,
    status: t.status as TenantStatus,
    timezone: t.timezone,
    currency: t.currency,
    defaultLocale: t.defaultLocale,
    supportedLocales: Array.isArray(t.supportedLocales) ? (t.supportedLocales as string[]) : [t.defaultLocale],
    planId: t.planId,
    trialEndsAt: t.trialEndsAt?.toISOString() ?? null,
    suspendedForBilling: t.status === 'SUSPENDED' && (t.suspensionReason ?? '').startsWith('Billing:'),
    plan: t.plan
      ? {
          code: t.plan.code,
          features: (t.plan.features ?? {}) as Record<string, boolean>,
          limits: {
            maxBranches: t.plan.maxBranches,
            maxStations: t.plan.maxStations,
            maxStaff: t.plan.maxStaff,
            maxCustomers: t.plan.maxCustomers,
            storageLimitMb: t.plan.storageLimitMb,
          },
        }
      : null,
    booking: {
      slotIncrementMinutes: t.slotIncrementMinutes,
      holdMinutes: t.holdMinutes,
      minBookingMinutes: t.minBookingMinutes,
      maxBookingMinutes: t.maxBookingMinutes,
      maxAdvanceDays: t.maxAdvanceDays,
      advancePaymentPercent: t.advancePaymentPercent,
      cancellationCutoffMinutes: t.cancellationCutoffMinutes,
      cancellationRefundPercent: t.cancellationRefundPercent,
      graceMinutes: t.graceMinutes,
      allowExtensions: t.allowExtensions,
      maxExtensionMinutes: t.maxExtensionMinutes,
    },
    loyalty: { pointsPer100: t.loyaltyPointsPer100, pointValue: t.loyaltyPointValue.toFixed(2) },
    operations: {
      gstin: t.gstin,
      legalName: t.legalName,
      gamingGstRatePercent: t.gamingGstRatePercent.toFixed(2),
      gamingSacCode: t.gamingSacCode,
      foodSacCode: t.foodSacCode,
      allowSessionPause: t.allowSessionPause,
      maxPauseMinutes: t.maxPauseMinutes,
      overtimeGraceMinutes: t.overtimeGraceMinutes,
      autoNoShow: t.autoNoShow,
      staffDiscountLimitPercent: t.staffDiscountLimitPercent,
      attendanceGraceMinutes: t.attendanceGraceMinutes,
    },
    growth: { referrerPoints: t.referralReferrerPoints, refereePoints: t.referralRefereePoints, birthdayOfferPercent: t.birthdayOfferPercent, birthdayOfferValidDays: t.birthdayOfferValidDays },
  };
}

async function cacheGet(key: string): Promise<string | null> {
  if (env().TENANT_CACHE_TTL_SECONDS === 0) return null;
  try {
    return await redis().get(key);
  } catch (err) {
    logger.warn({ err, key }, 'tenant cache read failed; falling back to database');
    return null;
  }
}

async function cacheSet(key: string, value: string, ttl = env().TENANT_CACHE_TTL_SECONDS): Promise<void> {
  if (ttl === 0) return;
  try {
    await redis().set(key, value, 'EX', ttl);
  } catch (err) {
    logger.warn({ err, key }, 'tenant cache write failed');
  }
}

/** Load a tenant snapshot by id (used by workers and after host lookup). */
export async function loadTenantSnapshot(tenantId: string): Promise<TenantSnapshot | null> {
  const key = platformKey('tenant:v7', tenantId);
  const cached = await cacheGet(key);
  if (cached && cached !== NEGATIVE) return JSON.parse(cached) as TenantSnapshot;
  const row = await loadTenantRow({ id: tenantId });
  if (!row) return null;
  const snap = toSnapshot(row);
  await cacheSet(key, JSON.stringify(snap));
  return snap;
}

async function tenantIdForHost(classified: Extract<HostClassification, { kind: 'tenant_subdomain' | 'custom_domain' }>, host: string): Promise<string | null> {
  // The classification is part of the key: a hostname cached as an unknown custom domain must not
  // shadow the same hostname once it becomes a valid subdomain (or vice versa).
  const key = hostCacheKey(classified.kind, host);
  const cached = await cacheGet(key);
  if (cached === NEGATIVE) return null;
  if (cached) return cached;

  let tenantId: string | null = null;
  if (classified.kind === 'tenant_subdomain') {
    const row = await basePrisma().tenant.findUnique({ where: { slug: classified.slug }, select: { id: true } });
    tenantId = row?.id ?? null;
  } else {
    const row = await basePrisma().tenantDomain.findUnique({ where: { hostname: classified.hostname }, select: { tenantId: true, status: true } });
    tenantId = row && row.status === 'VERIFIED' ? row.tenantId : null;
  }
  // Short negative cache blunts host-header enumeration floods against the DB.
  await cacheSet(key, tenantId ?? NEGATIVE, tenantId ? env().TENANT_CACHE_TTL_SECONDS : Math.min(30, env().TENANT_CACHE_TTL_SECONDS));
  return tenantId;
}

function hostCacheKey(kind: 'tenant_subdomain' | 'custom_domain', host: string): string {
  return platformKey('host', kind === 'tenant_subdomain' ? 'sub' : 'custom', host);
}

export type HostResolution =
  | { kind: 'tenant'; tenant: TenantSnapshot }
  | { kind: 'platform_root' }
  | { kind: 'platform_admin' };

/** Resolve and verify. Throws AppError for unknown, inactive or suspended tenants. */
export async function resolveHost(rawHost: string | undefined, now = new Date()): Promise<HostResolution> {
  const classified = classifyHost(rawHost, env().PLATFORM_DOMAIN);
  if (classified.kind === 'invalid') throw new AppError('TENANT_NOT_FOUND', 'Unknown host');
  if (classified.kind === 'platform_root' || classified.kind === 'platform_admin') return { kind: classified.kind };

  const host = classified.kind === 'custom_domain' ? classified.hostname : `${classified.slug}.${env().PLATFORM_DOMAIN}`;
  const tenantId = await tenantIdForHost(classified, host);
  if (!tenantId) throw new AppError('TENANT_NOT_FOUND', 'Unknown host');

  const tenant = await loadTenantSnapshot(tenantId);
  if (!tenant) throw new AppError('TENANT_NOT_FOUND', 'Unknown host');
  assertTenantServable(tenant, now);
  return { kind: 'tenant', tenant };
}

/**
 * A cafe blocked only because of billing (trial over, or suspended with a "Billing:" reason) — its owner must still
 * be able to sign in and pay. Everything else stays blocked.
 */
export function billingLockedOnly(tenant: TenantSnapshot, now = new Date()): boolean {
  if (tenant.status === 'TRIAL') return Boolean(tenant.trialEndsAt && new Date(tenant.trialEndsAt) < now);
  return tenant.status === 'SUSPENDED' && tenant.suspendedForBilling;
}

/** Like resolveHost, but a billing-locked cafe resolves (flagged) instead of throwing. */
export async function resolveHostForBilling(rawHost: string | undefined, now = new Date()): Promise<{ tenant: TenantSnapshot; billingLocked: boolean } | null> {
  const classified = classifyHost(rawHost, env().PLATFORM_DOMAIN);
  if (classified.kind !== 'tenant_subdomain' && classified.kind !== 'custom_domain') return null;
  const host = classified.kind === 'custom_domain' ? classified.hostname : `${classified.slug}.${env().PLATFORM_DOMAIN}`;
  const tenantId = await tenantIdForHost(classified, host);
  const tenant = tenantId ? await loadTenantSnapshot(tenantId) : null;
  if (!tenant || !billingLockedOnly(tenant, now)) return null;
  return { tenant, billingLocked: true };
}

export function assertTenantServable(tenant: TenantSnapshot, now = new Date()): void {
  switch (tenant.status) {
    case 'ACTIVE':
      return;
    case 'TRIAL':
      if (tenant.trialEndsAt && new Date(tenant.trialEndsAt) < now) {
        throw new AppError('TENANT_INACTIVE', 'This cafe’s trial has ended');
      }
      return;
    case 'SUSPENDED':
      throw new AppError('TENANT_SUSPENDED', 'This cafe is temporarily unavailable');
    case 'PENDING':
    case 'CANCELLED':
      // Do not reveal that the tenant exists.
      throw new AppError('TENANT_NOT_FOUND', 'Unknown host');
  }
}

/** Call after any tenant / domain change (super admin, onboarding). */
export async function invalidateTenantCache(tenantId: string, hosts: string[] = []): Promise<void> {
  try {
    await redis().del(platformKey('tenant:v7', tenantId), ...hosts.flatMap((h) => [hostCacheKey('tenant_subdomain', h), hostCacheKey('custom_domain', h)]));
  } catch (err) {
    logger.warn({ err, tenantId }, 'tenant cache invalidation failed; entries expire by TTL');
  }
}

import express, { Router } from 'express';
import { fromPaise } from '@gcs/shared';
import { billingChangeSchema, billingCheckoutSchema } from '@gcs/validation';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { sendOk } from '../../http/response.js';
import { requireContext, requireTenant, requireTenantId } from '../../tenancy/context.js';
import { platformDb, withPlatformAccess } from '../../tenancy/platform-db.js';
import { invalidateTenantCache } from '../../tenancy/resolver.js';
import { audit, platformAudit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { razorpay, verifyWebhookSignature, type RazorpayCredentials, type RzSubscription } from '../payments/razorpay.js';

/**
 * SaaS subscription billing (spec §9): cafes pay the PLATFORM through Razorpay Subscriptions on the platform's own
 * Razorpay account (PLATFORM_RAZORPAY_*). The cafe's state only changes from signed platform webhooks (or a
 * server-side fetch of the subscription), never from the browser:
 *   activated / charged   → subscription ACTIVE, tenant ACTIVE on the paid plan, payment recorded;
 *   pending (retrying)    → PAST_DUE with a grace period (BILLING_GRACE_DAYS);
 *   halted                → GRACE (retries exhausted); suspended when the grace period ends;
 *   cancelled / completed → service runs to the end of the paid period, then the cafe is suspended.
 * A suspension for billing carries the reason prefix "Billing:" so the owner can still sign in and pay.
 */

const SYSTEM = { actor: { type: 'SYSTEM' as const, job: 'billing' }, reason: 'saas subscription billing' };
export const BILLING_SUSPEND_PREFIX = 'Billing:';

export function platformRazorpay(): RazorpayCredentials | null {
  const e = env();
  if (!e.PLATFORM_RAZORPAY_KEY_ID || !e.PLATFORM_RAZORPAY_KEY_SECRET) return null;
  return { keyId: e.PLATFORM_RAZORPAY_KEY_ID, keySecret: e.PLATFORM_RAZORPAY_KEY_SECRET, webhookSecret: e.PLATFORM_RAZORPAY_WEBHOOK_SECRET ?? null };
}

function requirePlatformRazorpay(): RazorpayCredentials {
  const c = platformRazorpay();
  if (!c) throw new AppError('SERVICE_UNAVAILABLE', 'Online subscription payments are not set up on this platform yet. Contact support to renew.');
  return c;
}

const toDate = (unix: number | null | undefined) => (unix ? new Date(unix * 1000) : null);

async function latestSubscription(tenantId: string) {
  return platformDb().tenantSubscription.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' }, include: { plan: true } });
}

async function planForRazorpayPlan(rzPlanId: string) {
  return platformDb().plan.findFirst({ where: { OR: [{ razorpayPlanIdMonthly: rzPlanId }, { razorpayPlanIdAnnual: rzPlanId }] } });
}

/* ------------------------------------------------------------------ cafe admin -------------------------------------- */

export const billingRouter: Router = Router();

billingRouter.get('/billing', requirePermission('billing:manage'), async (_req, res) => {
  const tenantId = requireTenantId();
  const data = await withPlatformAccess(SYSTEM, async () => {
    const [sub, plans, tenant] = await Promise.all([
      latestSubscription(tenantId),
      platformDb().plan.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
      platformDb().tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { status: true, trialEndsAt: true, suspensionReason: true, planId: true } }),
    ]);
    const payments = sub ? await platformDb().subscriptionPayment.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 50 }) : [];
    const [branches, stations, staff] = await Promise.all([
      platformDb().branch.count({ where: { tenantId, isActive: true } }),
      platformDb().station.count({ where: { tenantId, isActive: true } }),
      platformDb().staff.count({ where: { tenantId, isActive: true } }),
    ]);
    return { sub, plans, tenant, payments, usage: { branches, stations, staff } };
  });
  sendOk(res, {
    configured: Boolean(platformRazorpay()),
    locked: Boolean(requireContext().billingLocked),
    tenant: { status: data.tenant.status, trialEndsAt: data.tenant.trialEndsAt, suspendedForBilling: (data.tenant.suspensionReason ?? '').startsWith(BILLING_SUSPEND_PREFIX), planId: data.tenant.planId },
    usage: data.usage,
    subscription: data.sub
      ? {
          id: data.sub.id,
          status: data.sub.status,
          billingCycle: data.sub.billingCycle,
          plan: { id: data.sub.plan.id, code: data.sub.plan.code, name: data.sub.plan.name },
          hasRazorpay: Boolean(data.sub.razorpaySubscriptionId),
          currentPeriodStart: data.sub.currentPeriodStart,
          currentPeriodEnd: data.sub.currentPeriodEnd,
          trialEndsAt: data.sub.trialEndsAt,
          graceEndsAt: data.sub.graceEndsAt,
          cancelAtPeriodEnd: data.sub.cancelAtPeriodEnd,
          cancelledAt: data.sub.cancelledAt,
        }
      : null,
    plans: data.plans.map((p) => ({
      code: p.code,
      name: p.name,
      description: p.description,
      monthlyPrice: p.monthlyPrice.toFixed(2),
      annualPrice: p.annualPrice.toFixed(2),
      limits: { branches: p.maxBranches, stations: p.maxStations, staff: p.maxStaff, customers: p.maxCustomers },
      features: p.features,
      purchasable: { MONTHLY: Boolean(p.razorpayPlanIdMonthly), ANNUAL: Boolean(p.razorpayPlanIdAnnual) },
    })),
    payments: data.payments.map((p) => ({ id: p.id, amount: p.amount.toFixed(2), status: p.status, periodStart: p.periodStart, periodEnd: p.periodEnd, paidAt: p.paidAt, failureReason: p.failureReason, invoiceId: p.razorpayInvoiceId, createdAt: p.createdAt })),
  });
});

async function assertFits(tenantId: string, plan: { name: string; maxBranches: number; maxStations: number; maxStaff: number }) {
  const [branches, stations, staff] = await Promise.all([
    platformDb().branch.count({ where: { tenantId, isActive: true } }),
    platformDb().station.count({ where: { tenantId, isActive: true } }),
    platformDb().staff.count({ where: { tenantId, isActive: true } }),
  ]);
  const over = [branches > plan.maxBranches && `${branches} branches (limit ${plan.maxBranches})`, stations > plan.maxStations && `${stations} stations (limit ${plan.maxStations})`, staff > plan.maxStaff && `${staff} active staff (limit ${plan.maxStaff})`].filter(Boolean);
  if (over.length) throw new AppError('PLAN_LIMIT_REACHED', `${plan.name} does not fit your cafe: ${over.join(', ')}. Remove some first.`);
}

/** Starts a Razorpay subscription; the owner completes the mandate on Razorpay's hosted page. */
billingRouter.post('/billing/checkout', requirePermission('billing:manage'), async (req, res) => {
  const body = billingCheckoutSchema.parse(req.body);
  const creds = requirePlatformRazorpay();
  const tenant = requireTenant();
  const result = await withPlatformAccess(SYSTEM, async () => {
    const plan = await platformDb().plan.findFirst({ where: { code: body.planCode, isActive: true } });
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found');
    const rzPlan = body.cycle === 'ANNUAL' ? plan.razorpayPlanIdAnnual : plan.razorpayPlanIdMonthly;
    if (!rzPlan) throw new AppError('BAD_REQUEST', `${plan.name} cannot be bought ${body.cycle === 'ANNUAL' ? 'yearly' : 'monthly'} online yet`);
    await assertFits(tenant.id, plan);
    const sub = await latestSubscription(tenant.id);
    if (sub?.razorpaySubscriptionId && (sub.status === 'ACTIVE' || sub.status === 'PAST_DUE') && !sub.cancelAtPeriodEnd) {
      throw new AppError('CONFLICT', 'You already have a running subscription. Change the plan instead.');
    }
    // Paying during the trial starts billing when the trial ends, so trial days are not lost.
    const trialEnd = sub?.status === 'TRIALING' && sub.trialEndsAt && sub.trialEndsAt.getTime() > Date.now() + 3_600_000 ? Math.floor(sub.trialEndsAt.getTime() / 1000) : undefined;
    const rz = await razorpay.createSubscription(creds, { planId: rzPlan, totalCount: body.cycle === 'ANNUAL' ? 10 : 120, notes: { tenantId: tenant.id, tenantSlug: tenant.slug, planCode: plan.code }, ...(trialEnd ? { startAt: trialEnd } : {}) });
    const data = { razorpaySubscriptionId: rz.id, billingCycle: body.cycle, cancelAtPeriodEnd: false };
    const row =
      sub && !sub.razorpaySubscriptionId && (sub.status === 'TRIALING' || sub.status === 'EXPIRED')
        ? await platformDb().tenantSubscription.update({ where: { id: sub.id }, data })
        : await platformDb().tenantSubscription.create({ data: { tenantId: tenant.id, planId: plan.id, status: sub?.status === 'TRIALING' ? 'TRIALING' : 'PAST_DUE', trialEndsAt: sub?.trialEndsAt ?? null, ...data } });
    return { rz, row, plan };
  });
  await audit({ action: 'billing.checkout_started', entityType: 'tenant_subscription', entityId: result.row.id, after: { plan: result.plan.code, cycle: body.cycle } });
  sendOk(res, { subscriptionId: result.rz.id, checkoutUrl: result.rz.short_url ?? null, keyId: creds.keyId, plan: result.plan.code }, undefined, 201);
});

/** Pull the latest state from Razorpay (the owner pressed "I've paid"); same handler as the webhook. */
billingRouter.post('/billing/refresh', requirePermission('billing:manage'), async (_req, res) => {
  const creds = requirePlatformRazorpay();
  const tenantId = requireTenantId();
  const sub = await withPlatformAccess(SYSTEM, () => latestSubscription(tenantId));
  if (!sub?.razorpaySubscriptionId) throw new AppError('NOT_FOUND', 'No online subscription yet');
  const rz = await razorpay.fetchSubscription(creds, sub.razorpaySubscriptionId);
  await applySubscriptionState(rz, null, 'refresh');
  sendOk(res, { status: rz.status });
});

billingRouter.post('/billing/change', requirePermission('billing:manage'), async (req, res) => {
  const body = billingChangeSchema.parse(req.body);
  const creds = requirePlatformRazorpay();
  const tenantId = requireTenantId();
  const { sub, plan, rzPlan } = await withPlatformAccess(SYSTEM, async () => {
    const sub = await latestSubscription(tenantId);
    if (!sub?.razorpaySubscriptionId || sub.status !== 'ACTIVE') throw new AppError('CONFLICT', 'Plan changes need an active online subscription');
    const plan = await platformDb().plan.findFirst({ where: { code: body.planCode, isActive: true } });
    if (!plan) throw new AppError('NOT_FOUND', 'Plan not found');
    if (plan.id === sub.planId && body.cycle === sub.billingCycle) throw new AppError('BAD_REQUEST', 'You are already on this plan');
    const rzPlan = body.cycle === 'ANNUAL' ? plan.razorpayPlanIdAnnual : plan.razorpayPlanIdMonthly;
    if (!rzPlan) throw new AppError('BAD_REQUEST', `${plan.name} cannot be bought this way online yet`);
    await assertFits(tenantId, plan);
    return { sub, plan, rzPlan };
  });
  await razorpay.updateSubscription(creds, sub.razorpaySubscriptionId!, rzPlan, body.when);
  if (body.when === 'now') {
    await withPlatformAccess(SYSTEM, async () => {
      await platformDb().tenantSubscription.update({ where: { id: sub.id }, data: { planId: plan.id, billingCycle: body.cycle } });
      await platformDb().tenant.update({ where: { id: tenantId }, data: { planId: plan.id } });
    });
    await invalidateTenantCache(tenantId);
  }
  await audit({ action: 'billing.plan_changed', entityType: 'tenant_subscription', entityId: sub.id, before: { plan: sub.plan.code, cycle: sub.billingCycle }, after: { plan: plan.code, cycle: body.cycle, when: body.when } });
  sendOk(res, { plan: plan.code, effective: body.when });
});

billingRouter.post('/billing/cancel', requirePermission('billing:manage'), async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
  const creds = requirePlatformRazorpay();
  const tenantId = requireTenantId();
  const sub = await withPlatformAccess(SYSTEM, () => latestSubscription(tenantId));
  if (!sub?.razorpaySubscriptionId || !['ACTIVE', 'PAST_DUE', 'GRACE'].includes(sub.status)) throw new AppError('CONFLICT', 'There is no running subscription to cancel');
  if (sub.cancelAtPeriodEnd) throw new AppError('CONFLICT', 'Already cancelled. Service runs until the end of the paid period.');
  await razorpay.cancelSubscription(creds, sub.razorpaySubscriptionId, true);
  await withPlatformAccess(SYSTEM, () => platformDb().tenantSubscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true } }));
  await audit({ action: 'billing.cancelled', entityType: 'tenant_subscription', entityId: sub.id, after: { atPeriodEnd: true, reason: reason ?? null, by: currentStaff().staffId } });
  sendOk(res, { cancelAtPeriodEnd: true, serviceUntil: sub.currentPeriodEnd });
});

/* ------------------------------------------------------------------ state machine ----------------------------------- */

interface RzSubPayment {
  id: string;
  amount: number;
  status: string;
  invoice_id?: string | null;
  error_description?: string | null;
}

/** Applies a Razorpay subscription (and optional payment) to our rows. Idempotent: replays converge on the same state. */
export async function applySubscriptionState(rz: RzSubscription, payment: RzSubPayment | null, event: string, now = new Date()): Promise<string> {
  return withPlatformAccess(SYSTEM, async () => {
    const db = platformDb();
    const sub = await db.tenantSubscription.findUnique({ where: { razorpaySubscriptionId: rz.id }, include: { tenant: { select: { id: true, status: true, suspensionReason: true, planId: true } } } });
    if (!sub) return 'unknown_subscription';
    const tenantId = sub.tenantId;
    const plan = await planForRazorpayPlan(rz.plan_id);
    const periodStart = toDate(rz.current_start);
    const periodEnd = toDate(rz.current_end);
    const billingSuspended = sub.tenant.status === 'SUSPENDED' && (sub.tenant.suspensionReason ?? '').startsWith(BILLING_SUSPEND_PREFIX);

    if (payment) {
      const amount = fromPaise(BigInt(payment.amount));
      const status = payment.status === 'captured' ? 'PAID' : payment.status === 'refunded' ? 'REFUNDED' : 'FAILED';
      await db.subscriptionPayment.upsert({
        where: { razorpayPaymentId: payment.id },
        create: { tenantId, subscriptionId: sub.id, razorpayPaymentId: payment.id, razorpayInvoiceId: payment.invoice_id ?? null, amount, status, periodStart, periodEnd, paidAt: status === 'PAID' ? now : null, failureReason: status === 'FAILED' ? (payment.error_description ?? 'Payment failed').slice(0, 500) : null },
        update: { status, ...(status === 'PAID' ? { paidAt: now, failureReason: null } : {}) },
      });
    }

    let outcome = 'ignored';
    if (rz.status === 'active' || rz.status === 'authenticated') {
      const paid = rz.status === 'active';
      await db.tenantSubscription.update({
        where: { id: sub.id },
        data: { status: paid ? 'ACTIVE' : sub.status === 'TRIALING' ? 'TRIALING' : sub.status, ...(plan ? { planId: plan.id, billingCycle: plan.razorpayPlanIdAnnual === rz.plan_id ? 'ANNUAL' : 'MONTHLY' } : {}), ...(paid ? { currentPeriodStart: periodStart, currentPeriodEnd: periodEnd, graceEndsAt: null } : {}) },
      });
      if (paid) {
        await db.tenant.update({ where: { id: tenantId }, data: { ...(plan ? { planId: plan.id } : {}), ...(sub.tenant.status === 'TRIAL' || billingSuspended ? { status: 'ACTIVE', suspensionReason: null, trialEndsAt: null } : {}) } });
        // Older subscription rows (an earlier mandate) are superseded.
        await db.tenantSubscription.updateMany({ where: { tenantId, id: { not: sub.id }, status: { in: ['TRIALING', 'PAST_DUE', 'GRACE'] } }, data: { status: 'EXPIRED' } });
      }
      outcome = paid ? 'active' : 'authenticated';
    } else if (rz.status === 'pending' || rz.status === 'halted') {
      const graceEndsAt = sub.graceEndsAt ?? new Date(now.getTime() + env().BILLING_GRACE_DAYS * 86_400_000);
      await db.tenantSubscription.update({ where: { id: sub.id }, data: { status: rz.status === 'halted' ? 'GRACE' : 'PAST_DUE', graceEndsAt } });
      outcome = rz.status;
    } else if (rz.status === 'cancelled' || rz.status === 'completed' || rz.status === 'expired') {
      await db.tenantSubscription.update({ where: { id: sub.id }, data: { status: rz.status === 'cancelled' ? 'CANCELLED' : 'EXPIRED', cancelledAt: sub.cancelledAt ?? now } });
      outcome = rz.status;
    }
    await platformAudit({ action: `billing.${event}`, targetTenantId: tenantId, targetType: 'tenant_subscription', targetId: sub.id, metadata: { razorpayStatus: rz.status, outcome, paymentId: payment?.id ?? null }, adminId: null });
    await invalidateTenantCache(tenantId);
    return outcome;
  });
}

/** Sweep: suspend cafes whose grace period ended or whose cancelled subscription ran out. Returns how many. */
export async function runBillingSweep(now = new Date()): Promise<number> {
  return withPlatformAccess(SYSTEM, async () => {
    const db = platformDb();
    const due = await db.tenantSubscription.findMany({
      where: {
        OR: [
          { status: { in: ['PAST_DUE', 'GRACE'] }, graceEndsAt: { lt: now } },
          { status: { in: ['CANCELLED', 'EXPIRED'] }, currentPeriodEnd: { lt: now } },
          { status: 'ACTIVE', cancelAtPeriodEnd: true, currentPeriodEnd: { lt: now } },
        ],
        tenant: { status: 'ACTIVE' },
      },
      select: { id: true, tenantId: true, status: true },
    });
    let suspended = 0;
    for (const s of due) {
      // Only the latest subscription row decides (an older lapsed mandate must not suspend a cafe that re-subscribed).
      const latest = await db.tenantSubscription.findFirst({ where: { tenantId: s.tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      if (latest?.id !== s.id) continue;
      const reason = s.status === 'PAST_DUE' || s.status === 'GRACE' ? `${BILLING_SUSPEND_PREFIX} renewal payment failed and the grace period ended` : `${BILLING_SUSPEND_PREFIX} subscription ended`;
      const r = await db.tenant.updateMany({ where: { id: s.tenantId, status: 'ACTIVE' }, data: { status: 'SUSPENDED', suspensionReason: reason } });
      if (!r.count) continue;
      if (s.status === 'ACTIVE') await db.tenantSubscription.update({ where: { id: s.id }, data: { status: 'CANCELLED', cancelledAt: now } });
      await platformAudit({ action: 'billing.tenant_suspended', targetTenantId: s.tenantId, targetType: 'tenant', targetId: s.tenantId, metadata: { reason }, adminId: null });
      await invalidateTenantCache(s.tenantId);
      suspended += 1;
    }
    return suspended;
  });
}

/* ------------------------------------------------------------------ platform webhook -------------------------------- */

/**
 * POST /api/v1/webhooks/platform-razorpay (configured once in the platform's Razorpay dashboard).
 * Signed with PLATFORM_RAZORPAY_WEBHOOK_SECRET; each event is stored once (UNIQUE tenant+provider+event id) under
 * the tenant that owns the subscription, so redeliveries are no-ops.
 */
export const platformBillingWebhookRouter: Router = Router();

platformBillingWebhookRouter.post('/', express.raw({ type: '*/*', limit: '512kb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const secret = env().PLATFORM_RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !verifyWebhookSignature(raw, req.get('x-razorpay-signature'), secret)) {
    logger.warn('platform billing webhook with a missing or invalid signature');
    res.status(400).json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature' } });
    return;
  }
  let body: { event: string; payload: { subscription?: { entity: RzSubscription }; payment?: { entity: RzSubPayment & { subscription_id?: string } } } };
  try {
    body = JSON.parse(raw.toString('utf8')) as typeof body;
  } catch {
    res.status(400).json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON' } });
    return;
  }
  const sub = body.payload.subscription?.entity;
  if (!sub) {
    res.json({ ok: true, data: { ignored: true } });
    return;
  }
  const eventId = `platform:${req.get('x-razorpay-event-id') ?? `${body.event}:${sub.id}:${body.payload.payment?.entity.id ?? sub.status}`}`.slice(0, 100);
  const owner = await withPlatformAccess(SYSTEM, () => platformDb().tenantSubscription.findUnique({ where: { razorpaySubscriptionId: sub.id }, select: { tenantId: true } }));
  if (!owner) {
    res.json({ ok: true, data: { ignored: true } });
    return;
  }
  const stored = await withPlatformAccess(SYSTEM, async () => {
    try {
      return await platformDb().webhookEvent.create({ data: { tenantId: owner.tenantId, provider: 'RAZORPAY', eventId, eventType: body.event.slice(0, 80), signatureValid: true, payload: body as unknown as Prisma.InputJsonValue, status: 'RECEIVED', attempts: 1 } });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      const existing = await platformDb().webhookEvent.findFirstOrThrow({ where: { tenantId: owner.tenantId, provider: 'RAZORPAY', eventId } });
      if (existing.status === 'PROCESSED' || existing.status === 'IGNORED') return null;
      return platformDb().webhookEvent.update({ where: { id: existing.id }, data: { attempts: { increment: 1 } } });
    }
  });
  if (!stored) {
    res.json({ ok: true, data: { duplicate: true } });
    return;
  }
  try {
    const outcome = await applySubscriptionState(sub, body.payload.payment?.entity ?? null, body.event.replace(/[^a-z_.]/gi, '').slice(0, 60));
    await withPlatformAccess(SYSTEM, () => platformDb().webhookEvent.update({ where: { id: stored.id }, data: { status: outcome === 'ignored' ? 'IGNORED' : 'PROCESSED', processedAt: new Date(), error: null } }));
    res.json({ ok: true, data: { outcome } });
  } catch (err) {
    logger.error({ err, eventId }, 'platform billing webhook failed');
    await withPlatformAccess(SYSTEM, () => platformDb().webhookEvent.update({ where: { id: stored.id }, data: { status: 'FAILED', error: String((err as Error).message).slice(0, 1000) } }));
    res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: 'Processing failed; Razorpay will retry' } });
  }
});

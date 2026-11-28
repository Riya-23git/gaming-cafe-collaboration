import { addMinutes, signedCash } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { formatSlot, rupees, type Tx } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { payFromWallet, runCaptureHooks, startOnlinePayment, type OnlineCheckout } from '../payments/engine.js';

/**
 * Memberships: a plan gives a percentage discount on gaming and/or included (prepaid) hours for a number of days.
 * Buying is paid like anything else (Razorpay, wallet, or at the counter); the membership is granted inside the
 * capture transaction. Buying again while a membership is running queues the new one to start when the current
 * one ends (same plan: the running one is extended and its hours topped up).
 */

const db = () => tenantDb();
export const MEMBERSHIP_REMINDER_DAYS = 3;

/** Grants (or extends) a membership for a captured payment. Runs inside the payment transaction. */
export async function grantMembership(tx: Tx, input: { userId: string; planId: string; paymentId: string; now?: Date }): Promise<{ membershipId: string; label: string } | null> {
  const now = input.now ?? new Date();
  const plan = await tx.membershipPlan.findFirst({ where: { id: input.planId } });
  if (!plan) return null;
  const current = await tx.userMembership.findFirst({ where: { userId: input.userId, status: 'ACTIVE', endsAt: { gt: now } }, orderBy: { endsAt: 'desc' } });
  const days = plan.durationDays * 1440;
  if (current && current.membershipPlanId === plan.id) {
    await tx.userMembership.update({ where: { id: current.id }, data: { endsAt: addMinutes(current.endsAt, days), hoursRemaining: { increment: plan.includedHours.toFixed(2) } } });
    return { membershipId: current.id, label: `${plan.name} membership (renewed)` };
  }
  const startsAt = current ? current.endsAt : now;
  const m = await tx.userMembership.create({
    data: { tenantId: requireTenantId(), userId: input.userId, membershipPlanId: plan.id, paymentId: input.paymentId, status: 'ACTIVE', startsAt, endsAt: addMinutes(startsAt, days), hoursRemaining: plan.includedHours.toFixed(2), priceSnapshot: plan.price.toFixed(2) },
  });
  return { membershipId: m.id, label: `${plan.name} membership` };
}

async function activePlan(planId: string) {
  const plan = await db().membershipPlan.findFirst({ where: { id: planId, isActive: true } });
  if (!plan) throw new AppError('NOT_FOUND', 'Membership plan not found');
  return plan;
}

/** Customer buys a membership online or from the wallet. */
export async function purchaseMembership(userId: string, planId: string, method: 'ONLINE' | 'WALLET'): Promise<OnlineCheckout | { method: 'WALLET'; paymentId: string; status: 'ACTIVE' }> {
  const plan = await activePlan(planId);
  const amount = plan.price.toFixed(2);
  if (Number(amount) <= 0) throw new AppError('CONFLICT', 'This plan has no price set');
  if (method === 'ONLINE') return startOnlinePayment({ userId, purpose: 'MEMBERSHIP', amount, description: `${plan.name} membership`, metadata: { planId } });
  const paymentId = await payFromWallet({ userId, purpose: 'MEMBERSHIP', amount, reason: `${plan.name} membership`, metadata: { planId } });
  return { method: 'WALLET', paymentId, status: 'ACTIVE' };
}

/** Staff sells a membership at the counter (cash goes into the seller's open shift). */
export async function sellMembership(input: { userId: string; planId: string; method: 'CASH' | 'UPI' | 'CARD' | 'WALLET'; reference?: string; staffId: string }) {
  const plan = await activePlan(input.planId);
  const amount = plan.price.toFixed(2);
  const user = await db().user.findFirst({ where: { id: input.userId, staff: { is: null } } });
  if (!user) throw new AppError('NOT_FOUND', 'Customer not found');
  if (input.method === 'WALLET') {
    const paymentId = await payFromWallet({ userId: input.userId, purpose: 'MEMBERSHIP', amount, reason: `${plan.name} membership (counter)`, metadata: { planId: plan.id } });
    await audit({ action: 'membership.sold', entityType: 'user', entityId: input.userId, after: { plan: plan.name, method: 'WALLET', paymentId } });
    return { paymentId };
  }
  const shift = await db().staffShift.findFirst({ where: { staffId: input.staffId, status: 'OPEN' }, select: { id: true, branchId: true } });
  if (input.method === 'CASH' && !shift) throw new AppError('CONFLICT', 'Open your shift (cash drawer) before taking cash');
  const paymentId = await db().$transaction(async (tx) => {
    const tenantId = requireTenantId();
    const p = await tx.payment.create({
      data: { tenantId, purpose: 'MEMBERSHIP', method: input.method, provider: 'MANUAL', status: 'CAPTURED', userId: input.userId, amount, capturedAt: new Date(), receivedById: input.staffId, shiftId: shift?.id ?? null, metadata: { planId: plan.id, reference: input.reference ?? null } },
    });
    if (input.method === 'CASH') await tx.cashTransaction.create({ data: { tenantId, branchId: shift!.branchId, shiftId: shift!.id, paymentId: p.id, type: 'SALE', amount: signedCash('SALE', amount), reason: `${plan.name} membership`, createdById: input.staffId } });
    const granted = await grantMembership(tx, { userId: input.userId, planId: plan.id, paymentId: p.id });
    if (!granted) throw new AppError('NOT_FOUND', 'Membership plan not found');
    return p.id;
  });
  await audit({ action: 'membership.sold', entityType: 'user', entityId: input.userId, after: { plan: plan.name, method: input.method, paymentId } });
  await runCaptureHooks(paymentId);
  await notifyCustomer({ userId: input.userId, templateKey: 'payment_received', params: [rupees(amount), `${plan.name} membership`], title: 'Membership active', data: { paymentId } });
  return { paymentId };
}

export async function myMemberships(userId: string) {
  const now = new Date();
  const rows = await db().userMembership.findMany({ where: { userId }, orderBy: { startsAt: 'desc' }, take: 20, include: { membershipPlan: { select: { name: true, discountPercent: true, includedHours: true, benefits: true } } } });
  return rows.map((m) => ({
    id: m.id,
    plan: m.membershipPlan.name,
    discountPercent: m.membershipPlan.discountPercent.toFixed(2),
    includedHours: m.membershipPlan.includedHours.toFixed(2),
    benefits: m.membershipPlan.benefits,
    status: m.status === 'ACTIVE' && m.endsAt <= now ? 'EXPIRED' : m.status === 'ACTIVE' && m.startsAt > now ? 'UPCOMING' : m.status,
    startsAt: m.startsAt,
    endsAt: m.endsAt,
    hoursRemaining: m.hoursRemaining.toFixed(2),
    price: m.priceSnapshot.toFixed(2),
  }));
}

/** Sweep: mark ended memberships expired (idempotent). */
export async function expireMembership(id: string, now = new Date()): Promise<boolean> {
  const r = await db().userMembership.updateMany({ where: { id, status: 'ACTIVE', endsAt: { lte: now } }, data: { status: 'EXPIRED' } });
  return r.count > 0;
}

/** Sweep: WhatsApp a few days before a membership ends (once per membership). */
export async function remindMembershipExpiry(id: string): Promise<boolean> {
  const m = await db().userMembership.findFirst({ where: { id, status: 'ACTIVE' }, include: { membershipPlan: { select: { name: true } } } });
  if (!m) return false;
  const already = await db().notification.count({ where: { userId: m.userId, templateKey: 'membership_expiry', data: { path: '$.membershipId', equals: m.id } } });
  if (already) return false;
  // A queued renewal means nothing is about to lapse.
  const next = await db().userMembership.count({ where: { userId: m.userId, status: 'ACTIVE', startsAt: { gte: m.endsAt } } });
  if (next) return false;
  await notifyCustomer({ userId: m.userId, templateKey: 'membership_expiry', params: [m.membershipPlan.name, formatSlot(m.endsAt), m.hoursRemaining.toFixed(2).replace(/\.00$/, '')], title: 'Membership ending soon', data: { membershipId: m.id } });
  return true;
}

import { addMinutes, localIsoDate, signedCash } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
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
  // A game pass runs on its own: it starts at once and never queues behind (or holds up) a membership.
  const current = await tx.userMembership.findFirst({ where: { userId: input.userId, status: 'ACTIVE', endsAt: { gt: now }, membershipPlan: { isGamePass: plan.isGamePass } }, orderBy: { endsAt: 'desc' } });
  const days = plan.durationDays * 1440;
  if (current && current.membershipPlanId === plan.id && plan.isGamePass) {
    // Buying the same game pass again (allowed only once the old one has no hours left): close the old pass and
    // start a fresh one below with the full hours and days.
    await tx.userMembership.update({ where: { id: current.id }, data: { status: 'EXPIRED' } });
  } else if (current && current.membershipPlanId === plan.id) {
    await tx.userMembership.update({ where: { id: current.id }, data: { endsAt: addMinutes(current.endsAt, days), hoursRemaining: { increment: plan.includedHours.toFixed(2) } } });
    return { membershipId: current.id, label: `${plan.name} ${kindLabel(plan)} (renewed)` };
  }
  const startsAt = current && !plan.isGamePass ? current.endsAt : now;
  // What the customer actually paid (the pass key price, when they used the key).
  const paid = await tx.payment.findFirst({ where: { id: input.paymentId }, select: { amount: true } });
  const m = await tx.userMembership.create({
    data: { tenantId: requireTenantId(), userId: input.userId, membershipPlanId: plan.id, paymentId: input.paymentId, status: 'ACTIVE', startsAt, endsAt: addMinutes(startsAt, days), hoursRemaining: plan.includedHours.toFixed(2), priceSnapshot: (paid?.amount ?? plan.price).toFixed(2) },
  });
  return { membershipId: m.id, label: `${plan.name} ${kindLabel(plan)}` };
}

const kindLabel = (plan: { isGamePass: boolean }) => (plan.isGamePass ? 'game pass' : 'membership');

/** The plan a MEMBERSHIP payment bought (every sale stores its planId on the payment). */
export const planIdOfPayment = (p: { purpose: string; metadata: unknown }): string | null => (p.purpose === 'MEMBERSHIP' ? ((p.metadata as { planId?: string } | null)?.planId ?? null) : null);

/**
 * Reports show a game pass sale as "GAME_PASS" instead of "MEMBERSHIP" (both are stored as membership payments).
 * Returns a function giving the purpose to show for each payment.
 */
export async function paymentPurposeLabeller(payments: Array<{ purpose: string; metadata: unknown }>): Promise<(p: { purpose: string; metadata: unknown }) => string> {
  const ids = [...new Set(payments.map(planIdOfPayment).filter((x): x is string => Boolean(x)))];
  const passes = ids.length ? new Set((await db().membershipPlan.findMany({ where: { id: { in: ids }, isGamePass: true }, select: { id: true } })).map((x) => x.id)) : new Set<string>();
  return (p) => (passes.has(planIdOfPayment(p) ?? '') ? 'GAME_PASS' : p.purpose);
}

/**
 * The price to charge. With no key it is the normal price. A pass key must match the plan's key (one key for
 * everyone, compared without case) and then the lower pass key price applies.
 */
export function planPrice(plan: { price: { toFixed(n: number): string }; passKey: string | null; passKeyPrice: { toFixed(n: number): string } | null }, passKey?: string): { amount: string; keyUsed: boolean } {
  const key = passKey?.trim().toUpperCase();
  if (!key) return { amount: plan.price.toFixed(2), keyUsed: false };
  if (!plan.passKey || !plan.passKeyPrice || key !== plan.passKey.toUpperCase()) throw new AppError('VALIDATION_FAILED', 'That pass key is not valid');
  return { amount: plan.passKeyPrice.toFixed(2), keyUsed: true };
}

/**
 * A game pass is sold again only when the customer's current one is finished: every hour used (10 h → 0 h) or its
 * days are over. Until then the same pass cannot be bought twice.
 */
export async function assertPassCanBeSold(userId: string, plan: { id: string; name: string; isGamePass: boolean }, now = new Date()) {
  if (!plan.isGamePass) return;
  const live = await db().userMembership.findFirst({ where: { userId, membershipPlanId: plan.id, status: 'ACTIVE', endsAt: { gt: now }, hoursRemaining: { gt: 0 } }, orderBy: { endsAt: 'desc' } });
  if (!live) return;
  const [y, m, d] = localIsoDate(live.endsAt, requireTenant().timezone).split('-');
  throw new AppError('CONFLICT', `This customer's ${plan.name} still has ${Number(live.hoursRemaining.toFixed(2))} h left (valid till ${d}/${m}/${y}). A new pass can be sold when all the hours are used or the pass ends.`, [{ path: 'planId', message: 'Pass still running' }]);
}

async function activePlan(planId: string) {
  const plan = await db().membershipPlan.findFirst({ where: { id: planId, isActive: true } });
  if (!plan) throw new AppError('NOT_FOUND', 'Membership plan not found');
  return plan;
}

/** Customer buys a membership online or from the wallet. */
export async function purchaseMembership(userId: string, planId: string, method: 'ONLINE' | 'WALLET', passKey?: string): Promise<OnlineCheckout | { method: 'WALLET'; paymentId: string; status: 'ACTIVE' }> {
  const plan = await activePlan(planId);
  if (!plan.showOnSite) throw new AppError('NOT_FOUND', 'Membership plan not found');
  // Game passes are paid for at the counter only; the website just shows the offer.
  if (plan.isGamePass) throw new AppError('CONFLICT', 'Game passes are sold at the cafe counter. Please ask the staff.');
  const { amount, keyUsed } = planPrice(plan, passKey);
  if (Number(amount) <= 0) throw new AppError('CONFLICT', 'This plan has no price set');
  const what = `${plan.name} ${kindLabel(plan)}${keyUsed ? ' (pass key)' : ''}`;
  if (method === 'ONLINE') return startOnlinePayment({ userId, purpose: 'MEMBERSHIP', amount, description: what, metadata: { planId, ...(keyUsed ? { passKey: 'yes' } : {}) } });
  const paymentId = await payFromWallet({ userId, purpose: 'MEMBERSHIP', amount, reason: what, metadata: { planId, ...(keyUsed ? { passKey: 'yes' } : {}) } });
  return { method: 'WALLET', paymentId, status: 'ACTIVE' };
}

/** Staff sells a membership at the counter (cash goes into the seller's open shift). */
export async function sellMembership(input: { userId: string; planId: string; method: 'CASH' | 'UPI' | 'CARD' | 'WALLET'; reference?: string; passKey?: string; staffId: string }) {
  const plan = await activePlan(input.planId);
  const { amount, keyUsed } = planPrice(plan, input.passKey);
  const what = `${plan.name} ${kindLabel(plan)}${keyUsed ? ' (pass key)' : ''}`;
  const user = await db().user.findFirst({ where: { id: input.userId, staff: { is: null } } });
  if (!user) throw new AppError('NOT_FOUND', 'Customer not found');
  await assertPassCanBeSold(input.userId, plan);
  if (input.method === 'WALLET') {
    const paymentId = await payFromWallet({ userId: input.userId, purpose: 'MEMBERSHIP', amount, reason: `${what} (counter)`, metadata: { planId: plan.id } });
    await audit({ action: 'membership.sold', entityType: 'user', entityId: input.userId, after: { plan: plan.name, method: 'WALLET', paymentId } });
    return { paymentId };
  }
  const shift = await db().staffShift.findFirst({ where: { staffId: input.staffId, status: 'OPEN' }, select: { id: true, branchId: true } });
  if (input.method === 'CASH' && !shift) throw new AppError('CONFLICT', 'Open your shift (cash drawer) before taking cash');
  const paymentId = await db().$transaction(async (tx) => {
    const tenantId = requireTenantId();
    const p = await tx.payment.create({
      data: { tenantId, purpose: 'MEMBERSHIP', method: input.method, provider: 'MANUAL', status: 'CAPTURED', userId: input.userId, amount, capturedAt: new Date(), receivedById: input.staffId, shiftId: shift?.id ?? null, metadata: { planId: plan.id, reference: input.reference ?? null, ...(keyUsed ? { passKey: 'yes' } : {}) } },
    });
    if (input.method === 'CASH') await tx.cashTransaction.create({ data: { tenantId, branchId: shift!.branchId, shiftId: shift!.id, paymentId: p.id, type: 'SALE', amount: signedCash('SALE', amount), reason: what, createdById: input.staffId } });
    const granted = await grantMembership(tx, { userId: input.userId, planId: plan.id, paymentId: p.id });
    if (!granted) throw new AppError('NOT_FOUND', 'Plan not found');
    return p.id;
  });
  await audit({ action: 'membership.sold', entityType: 'user', entityId: input.userId, after: { plan: plan.name, method: input.method, paymentId } });
  await runCaptureHooks(paymentId);
  await notifyCustomer({ userId: input.userId, templateKey: 'payment_received', params: [rupees(amount), what], title: plan.isGamePass ? 'Game pass active' : 'Membership active', data: { paymentId } });
  return { paymentId };
}

export async function myMemberships(userId: string) {
  const now = new Date();
  const rows = await db().userMembership.findMany({ where: { userId }, orderBy: { startsAt: 'desc' }, take: 20, include: { membershipPlan: { select: { name: true, discountPercent: true, includedHours: true, benefits: true, isGamePass: true } } } });
  return rows.map((m) => ({
    id: m.id,
    plan: m.membershipPlan.name,
    isGamePass: m.membershipPlan.isGamePass,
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

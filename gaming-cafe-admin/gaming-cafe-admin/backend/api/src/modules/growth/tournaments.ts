import { addMinutes, compareMoney } from '@gcs/shared';
import type { TournamentRegisterInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { formatSlot, type Actor, type Tx } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { payFromWallet, refundPayment, startOnlinePayment, syncProviderPayment, type OnlineCheckout } from '../payments/engine.js';
import { razorpay, razorpayCredentials } from '../payments/razorpay.js';

/**
 * Tournament registration. Slots are taken with a conditional atomic increment
 * (`registered_count < max_slots`), so a tournament can never be oversold. When it is full the customer joins the
 * tournament waitlist and is told on WhatsApp when a slot frees up. Paid entries hold their slot while the payment
 * is pending (15 minutes); unpaid entries are released by the maintenance sweep.
 */

const db = () => tenantDb();
export const ENTRY_HOLD_MINUTES = 15;
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

type RegisterResult =
  | { status: 'CONFIRMED' | 'WAITLISTED'; registrationId: string }
  | { status: 'PENDING_PAYMENT'; registrationId: string; checkout: OnlineCheckout };

async function openTournament(id: string, now: Date) {
  const t = await db().tournament.findFirst({ where: { id } });
  if (!t || t.status === 'DRAFT') throw new AppError('NOT_FOUND', 'Tournament not found');
  if (t.status !== 'PUBLISHED') throw new AppError('CONFLICT', 'Registration for this tournament is closed');
  if (t.registrationOpensAt && now < t.registrationOpensAt) throw new AppError('CONFLICT', `Registration opens ${formatSlot(t.registrationOpensAt)}`);
  if (now >= t.registrationClosesAt) throw new AppError('CONFLICT', 'Registration for this tournament has closed');
  return t;
}

/** Takes a slot atomically. Returns false when the tournament is full. */
async function takeSlot(tx: Tx, tournamentId: string): Promise<boolean> {
  const t = await tx.tournament.findFirstOrThrow({ where: { id: tournamentId }, select: { maxSlots: true } });
  const r = await tx.tournament.updateMany({ where: { id: tournamentId, registeredCount: { lt: t.maxSlots } }, data: { registeredCount: { increment: 1 } } });
  return r.count > 0;
}
async function freeSlot(tx: Tx, tournamentId: string) {
  await tx.tournament.updateMany({ where: { id: tournamentId, registeredCount: { gt: 0 } }, data: { registeredCount: { decrement: 1 } } });
}

export async function registerForTournament(tournamentId: string, userId: string, input: TournamentRegisterInput, now = new Date()): Promise<RegisterResult> {
  const t = await openTournament(tournamentId, now);
  const team = t.format === 'TEAM';
  if (team) {
    if (!input.teamName) throw new AppError('VALIDATION_FAILED', 'Enter your team name', [{ path: 'teamName', message: 'Required' }]);
    if (input.teamMembers.length !== t.teamSize - 1) throw new AppError('VALIDATION_FAILED', `Add ${t.teamSize - 1} team mate${t.teamSize - 1 === 1 ? '' : 's'} (teams of ${t.teamSize})`, [{ path: 'teamMembers', message: 'Wrong team size' }]);
  }
  const fee = t.entryFee.toFixed(2);
  const paid = compareMoney(fee, '0.00') > 0;
  const existing = await db().tournamentRegistration.findFirst({ where: { tournamentId, userId } });
  if (existing && (existing.status === 'CONFIRMED' || existing.status === 'PENDING_PAYMENT')) {
    if (existing.status === 'CONFIRMED') throw new AppError('CONFLICT', 'You are already registered');
    throw new AppError('CONFLICT', 'Your registration is waiting for payment. Finish paying from My tournaments.');
  }
  if (paid && input.method === 'WALLET') {
    const u = await db().user.findFirstOrThrow({ where: { id: userId }, select: { walletBalance: true } });
    if (compareMoney(u.walletBalance.toFixed(2), fee) < 0) throw new AppError('VALIDATION_FAILED', 'Not enough balance in your wallet', [{ path: 'method', message: 'Wallet too low' }]);
  }

  let result: { registrationId: string; status: 'CONFIRMED' | 'WAITLISTED' | 'PENDING_PAYMENT' };
  try {
    result = await db().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const gotSlot = await takeSlot(tx, tournamentId);
      const status = !gotSlot ? 'WAITLISTED' : paid ? 'PENDING_PAYMENT' : 'CONFIRMED';
      let teamId: string | null = existing?.teamId ?? null;
      if (team && !teamId) {
        const tm = await tx.tournamentTeam.create({ data: { tenantId, tournamentId, name: input.teamName!, captainUserId: userId, members: [{ name: 'Captain', gamerTag: input.gamerTag }, ...input.teamMembers] } });
        teamId = tm.id;
      } else if (team && teamId) {
        await tx.tournamentTeam.update({ where: { id: teamId }, data: { name: input.teamName!, members: [{ name: 'Captain', gamerTag: input.gamerTag }, ...input.teamMembers] } });
      }
      const reg = existing
        ? await tx.tournamentRegistration.update({ where: { id: existing.id }, data: { status, gamerTag: input.gamerTag, teamId, paymentId: null } })
        : await tx.tournamentRegistration.create({ data: { tenantId, tournamentId, userId, teamId, status, gamerTag: input.gamerTag } });
      return { registrationId: reg.id, status };
    });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', 'That team name is taken in this tournament', [{ path: 'teamName', message: 'Taken' }]);
    throw e;
  }
  await audit({ action: 'tournament.registered', entityType: 'tournament_registration', entityId: result.registrationId, after: { tournamentId, status: result.status } });

  if (result.status !== 'PENDING_PAYMENT') {
    if (result.status === 'CONFIRMED') await confirmedMessage(result.registrationId);
    return { status: result.status, registrationId: result.registrationId };
  }
  try {
    if (input.method === 'WALLET') {
      await payFromWallet({ userId, purpose: 'TOURNAMENT', amount: fee, reason: `Entry: ${t.title}`, metadata: { registrationId: result.registrationId } });
      return { status: 'CONFIRMED', registrationId: result.registrationId };
    }
    const checkout = await startOnlinePayment({ userId, purpose: 'TOURNAMENT', amount: fee, description: `Entry: ${t.title}`, metadata: { registrationId: result.registrationId } });
    await db().tournamentRegistration.update({ where: { id: result.registrationId }, data: { paymentId: checkout.paymentId } });
    return { status: 'PENDING_PAYMENT', registrationId: result.registrationId, checkout };
  } catch (err) {
    // Could not start the payment: give the slot back straight away.
    await releaseRegistration(result.registrationId, 'payment could not be started');
    throw err;
  }
}

/** Pays a registration that is still waiting for payment (e.g. the customer closed the payment window). */
export async function payRegistration(registrationId: string, userId: string, method: 'ONLINE' | 'WALLET') {
  const r = await db().tournamentRegistration.findFirst({ where: { id: registrationId, userId }, include: { tournament: true } });
  if (!r) throw new AppError('NOT_FOUND', 'Registration not found');
  if (r.status !== 'PENDING_PAYMENT') throw new AppError('CONFLICT', 'Nothing to pay for this registration');
  const fee = r.tournament.entryFee.toFixed(2);
  if (method === 'WALLET') {
    await payFromWallet({ userId, purpose: 'TOURNAMENT', amount: fee, reason: `Entry: ${r.tournament.title}`, metadata: { registrationId } });
    return { status: 'CONFIRMED' as const };
  }
  const checkout = await startOnlinePayment({ userId, purpose: 'TOURNAMENT', amount: fee, description: `Entry: ${r.tournament.title}`, metadata: { registrationId } });
  await db().tournamentRegistration.update({ where: { id: registrationId }, data: { paymentId: checkout.paymentId, updatedAt: new Date() } });
  return { status: 'PENDING_PAYMENT' as const, checkout };
}

/** Purpose handler (inside the capture transaction): confirm the entry; if its slot was released, try to take one again. */
export async function grantTournamentEntry(tx: Tx, payment: { id: string; userId: string | null; metadata: Record<string, string> }): Promise<{ label: string } | null> {
  const r = await tx.tournamentRegistration.findFirst({ where: { id: payment.metadata.registrationId ?? '' }, include: { tournament: { select: { title: true } } } });
  if (!r) return null;
  if (r.status === 'CONFIRMED') return { label: `entry for ${r.tournament.title}` };
  if (r.status !== 'PENDING_PAYMENT') {
    // The hold lapsed (CANCELLED) or the customer was moved to the waitlist: only confirm if a slot is free now.
    if (!(await takeSlot(tx, r.tournamentId))) return null;
  }
  await tx.tournamentRegistration.update({ where: { id: r.id }, data: { status: 'CONFIRMED', paymentId: payment.id } });
  return { label: `entry for ${r.tournament.title}` };
}

async function confirmedMessage(registrationId: string) {
  const r = await db().tournamentRegistration.findFirst({ where: { id: registrationId }, include: { tournament: { select: { title: true, startsAt: true } } } });
  if (!r || r.status !== 'CONFIRMED') return;
  await notifyCustomer({ userId: r.userId, templateKey: 'tournament_registration', params: [r.tournament.title, formatSlot(r.tournament.startsAt)], title: `Registered: ${r.tournament.title}`, data: { registrationId } });
}
export { confirmedMessage as tournamentConfirmedMessage };

/** Frees the slot of an unpaid or cancelled registration and tells waitlisted players. */
async function releaseRegistration(registrationId: string, why: string): Promise<boolean> {
  const freed = await db().$transaction(async (tx) => {
    const r = await tx.tournamentRegistration.findFirst({ where: { id: registrationId } });
    if (!r || (r.status !== 'PENDING_PAYMENT' && r.status !== 'CONFIRMED')) return null;
    const moved = await tx.tournamentRegistration.updateMany({ where: { id: r.id, status: r.status }, data: { status: 'CANCELLED' } });
    if (!moved.count) return null;
    await freeSlot(tx, r.tournamentId);
    return r.tournamentId;
  });
  if (!freed) return false;
  logger.info({ registrationId, why }, 'tournament slot released');
  await notifyWaitlist(freed);
  return true;
}

/** A slot opened up: the earliest waitlisted players are told (they register again to take it). */
async function notifyWaitlist(tournamentId: string) {
  const t = await db().tournament.findFirst({ where: { id: tournamentId } });
  if (!t || t.status !== 'PUBLISHED' || new Date() >= t.registrationClosesAt) return;
  const free = t.maxSlots - t.registeredCount;
  if (free <= 0) return;
  const waiting = await db().tournamentRegistration.findMany({ where: { tournamentId, status: 'WAITLISTED' }, orderBy: { createdAt: 'asc' }, take: free });
  for (const w of waiting) {
    await notifyCustomer({ userId: w.userId, templateKey: 'tournament_slot_open', params: [t.title], title: `A slot opened: ${t.title}`, data: { tournamentId, registrationId: w.id } });
  }
}

/** Customer cancels before registration closes: slot released, entry fee refunded in full (to the original method). */
export async function cancelRegistration(registrationId: string, actor: Actor, opts: { userId?: string; reason?: string; refund?: boolean } = {}) {
  const r = await db().tournamentRegistration.findFirst({ where: { id: registrationId, ...(opts.userId ? { userId: opts.userId } : {}) }, include: { tournament: true } });
  if (!r) throw new AppError('NOT_FOUND', 'Registration not found');
  if (actor.type === 'CUSTOMER' && new Date() >= r.tournament.registrationClosesAt) throw new AppError('CONFLICT', 'Registration has closed; contact the cafe to withdraw');
  if (r.status === 'WAITLISTED') {
    await db().tournamentRegistration.update({ where: { id: r.id }, data: { status: 'CANCELLED' } });
    return { status: 'CANCELLED', refunded: '0.00' };
  }
  if (!(await releaseRegistration(r.id, opts.reason ?? 'cancelled'))) throw new AppError('CONFLICT', 'This registration cannot be cancelled');
  let refunded = '0.00';
  if (opts.refund !== false && r.paymentId) {
    const p = await db().payment.findFirst({ where: { id: r.paymentId, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } } });
    if (p) {
      refunded = (Number(p.amount) - Number(p.amountRefunded)).toFixed(2);
      await refundPayment(p.id, refunded, opts.reason ?? `Withdrew from ${r.tournament.title}`, 'ORIGINAL', actor, `tour-cancel-${r.id}-${p.id}`);
    }
  }
  await audit({ action: 'tournament.registration_cancelled', entityType: 'tournament_registration', entityId: r.id, after: { by: actor.type, reason: opts.reason ?? null, refunded } });
  return { status: 'CANCELLED', refunded };
}

/** Sweep: an unpaid entry older than the hold is released (after checking Razorpay for a payment in flight). */
export async function expireUnpaidRegistration(registrationId: string, now = new Date()): Promise<boolean> {
  const r = await db().tournamentRegistration.findFirst({ where: { id: registrationId, status: 'PENDING_PAYMENT' } });
  if (!r || r.updatedAt > addMinutes(now, -ENTRY_HOLD_MINUTES)) return false;
  if (r.paymentId) {
    const p = await db().payment.findFirst({ where: { id: r.paymentId } });
    const creds = await razorpayCredentials();
    if (p?.providerOrderId && creds && p.status !== 'CAPTURED') {
      try {
        const { items } = await razorpay.orderPayments(creds, p.providerOrderId);
        const paidNow = items.find((i) => i.status === 'captured' || i.status === 'authorized');
        if (paidNow) {
          await syncProviderPayment(p.id, paidNow, { type: 'SYSTEM', id: null });
          return false;
        }
      } catch (err) {
        logger.warn({ registrationId, err: (err as Error).message }, 'could not check Razorpay before releasing a tournament slot');
      }
    }
  }
  return releaseRegistration(registrationId, 'unpaid');
}

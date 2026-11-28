import { AppError } from '../../lib/errors.js';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { pointsLedger } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { primaryOrigin } from '../public/seo-routes.js';

/**
 * Referral program. A new customer can sign up with a friend's code (or apply it before their first visit). When the
 * referred customer completes their first paid session, both get loyalty points (amounts set by the cafe). The reward
 * is granted once per referred customer: `users.referral_rewarded_at` is set with a conditional update.
 */

const db = () => tenantDb();

/** Links a new customer to the referrer behind `code`. Silently ignores unknown codes and self-referral. */
export async function attachReferrer(userId: string, code: string | undefined): Promise<boolean> {
  if (!code) return false;
  const referrer = await db().user.findFirst({ where: { referralCode: code, status: 'ACTIVE', staff: { is: null } }, select: { id: true } });
  if (!referrer || referrer.id === userId) return false;
  const r = await db().user.updateMany({ where: { id: userId, referredById: null }, data: { referredById: referrer.id } });
  if (r.count) await audit({ action: 'referral.linked', entityType: 'user', entityId: userId, after: { referrerId: referrer.id } });
  return r.count > 0;
}

/** Apply a friend's code after sign-up — only before the first completed visit. */
export async function applyReferralCode(userId: string, code: string) {
  const me = await db().user.findFirstOrThrow({ where: { id: userId }, select: { referredById: true, referralCode: true } });
  if (me.referredById) throw new AppError('CONFLICT', 'A referral code is already applied to your account');
  if (me.referralCode === code) throw new AppError('VALIDATION_FAILED', 'You cannot use your own code', [{ path: 'code', message: 'Own code' }]);
  const visits = await db().booking.count({ where: { userId, status: 'COMPLETED' } });
  if (visits) throw new AppError('CONFLICT', 'Referral codes can only be used before your first visit');
  if (!(await attachReferrer(userId, code))) throw new AppError('VALIDATION_FAILED', 'This code is not valid', [{ path: 'code', message: 'Unknown code' }]);
  return { applied: true };
}

/**
 * Called when a booking completes: rewards the referral the first time a referred customer finishes a session they
 * paid for (something above zero was paid). Idempotent.
 */
export async function maybeRewardReferral(bookingId: string): Promise<boolean> {
  const b = await db().booking.findFirst({ where: { id: bookingId, status: 'COMPLETED' }, select: { userId: true, amountPaid: true, amountRefunded: true, bookingNumber: true } });
  if (!b?.userId || Number(b.amountPaid) - Number(b.amountRefunded) <= 0) return false;
  const user = await db().user.findFirst({ where: { id: b.userId }, select: { referredById: true, referralRewardedAt: true, name: true } });
  if (!user?.referredById || user.referralRewardedAt) return false;
  const { referrerPoints, refereePoints } = requireTenant().growth;
  const done = await db().$transaction(async (tx) => {
    const took = await tx.user.updateMany({ where: { id: b.userId!, referralRewardedAt: null }, data: { referralRewardedAt: new Date() } });
    if (!took.count) return false;
    if (referrerPoints > 0) await pointsLedger(tx, user.referredById!, referrerPoints, 'EARN', null, `Referral reward: ${user.name ?? 'your friend'} played their first session`);
    if (refereePoints > 0) await pointsLedger(tx, b.userId!, refereePoints, 'EARN', bookingId, `Welcome reward for joining with a referral (${b.bookingNumber})`);
    return true;
  });
  if (!done) return false;
  await audit({ action: 'referral.rewarded', entityType: 'user', entityId: b.userId, after: { referrerId: user.referredById, referrerPoints, refereePoints } });
  if (referrerPoints > 0) await notifyCustomer({ userId: user.referredById, templateKey: 'referral_reward', params: [String(referrerPoints), user.name ?? 'Your friend'], title: 'Referral reward', data: { referredUserId: b.userId } });
  return true;
}

export async function referralSummary(userId: string) {
  const me = await db().user.findFirstOrThrow({ where: { id: userId }, select: { referralCode: true, referredById: true } });
  const [invited, rewarded, earned] = await Promise.all([
    db().user.count({ where: { referredById: userId } }),
    db().user.count({ where: { referredById: userId, referralRewardedAt: { not: null } } }),
    db().loyaltyTransaction.aggregate({ where: { userId, type: 'EARN', reason: { startsWith: 'Referral reward' } }, _sum: { points: true } }),
  ]);
  const visits = await db().booking.count({ where: { userId, status: 'COMPLETED' } });
  const g = requireTenant().growth;
  return {
    code: me.referralCode,
    shareUrl: `${await primaryOrigin()}/login?ref=${me.referralCode}`,
    invited,
    rewarded,
    pointsEarned: earned._sum.points ?? 0,
    rewards: { referrerPoints: g.referrerPoints, refereePoints: g.refereePoints },
    canApplyCode: !me.referredById && visits === 0,
    referred: Boolean(me.referredById),
  };
}

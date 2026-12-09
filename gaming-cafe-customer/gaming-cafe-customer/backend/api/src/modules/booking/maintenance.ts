import { addMinutes } from '@gcs/shared';
import { logger } from '../../lib/logger.js';
import { runAsTenant } from '../../tenancy/context.js';
import { platformDb, withPlatformAccess } from '../../tenancy/platform-db.js';
import { loadTenantSnapshot } from '../../tenancy/resolver.js';
import { enqueueNotification } from '../messaging/notify.js';
import { submitRefund } from '../payments/engine.js';
import { expireHold, sendReminder } from './engine.js';
import { autoNoShow, flagOvertime, warnSession } from '../ops/sessions.js';
import { markTimeUp, sendSessionReminder, SESSION_REMINDER_MINUTES } from '../ops/live-sessions.js';
import { checkPaymentLink } from '../ops/pos.js';
import { expireMembership, MEMBERSHIP_REMINDER_DAYS, remindMembershipExpiry } from '../growth/memberships.js';
import { ENTRY_HOLD_MINUTES, expireUnpaidRegistration } from '../growth/tournaments.js';
import { processWaitlist } from '../growth/waitlist.js';
import { sendBirthdayOffers, sendCampaign } from '../growth/marketing.js';
import { runBillingSweep } from '../platform/billing.js';
import { recheckDomains } from '../platform/domains.js';
import { SESSION_WARNING_MINUTES } from '@gcs/shared';

/**
 * Periodic safety net for booking operations, independent of Redis (runs on a plain timer in the worker):
 *  1. expire holds whose time is up (also checks Razorpay for in-flight payments first),
 *  2. re-queue customer notifications stuck in QUEUED (e.g. Redis was down when they were created),
 *  3. resubmit refunds that never reached Razorpay (network/5xx at the time),
 *  4. send reminders ~2 hours before confirmed sessions (once per booking),
 *  5. five-minute warnings and overtime flags for running sessions, automatic no-shows (cafes that enable it),
 *  6. check counter payment links that are still open (in case the webhook never arrived),
 *  7. session pop-ups: the 15-minute "starts soon" alert and the "time is up" alert (END / CONTINUE).
 * Every step is idempotent, so overlapping runs or multiple worker processes are harmless.
 */
export const REMINDER_LEAD_MINUTES = 120;

const SYSTEM = { actor: { type: 'SYSTEM' as const, job: 'booking-maintenance' }, reason: 'booking maintenance sweep' };

type Work = { tenantId: string; id: string };

async function forEachTenant(rows: Work[], fn: (id: string) => Promise<unknown>, label: string) {
  const byTenant = new Map<string, string[]>();
  for (const r of rows) byTenant.set(r.tenantId, [...(byTenant.get(r.tenantId) ?? []), r.id]);
  for (const [tenantId, ids] of byTenant) {
    const tenant = await loadTenantSnapshot(tenantId);
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') continue;
    await runAsTenant(tenant, async () => {
      for (const id of ids) {
        try {
          await fn(id);
        } catch (err) {
          logger.warn({ tenantId, id, label, err: (err as Error).message }, 'maintenance step failed');
        }
      }
    }, `sweep-${label}`);
  }
}

export interface MaintenanceResult {
  expired: number;
  requeued: number;
  refunds: number;
  reminders: number;
  warnings: number;
  overtime: number;
  noShows: number;
  paymentLinks: number;
  sessionReminders: number;
  timeUps: number;
  memberships: number;
  membershipReminders: number;
  tournamentEntries: number;
  waitlistNotified: number;
  campaigns: number;
  birthdayOffers: number;
  billingSuspended: number;
  domainsChecked: number;
}

let lastDomainRun = 0;

/** Birthday offers are checked at most once an hour per process (each send is deduplicated per customer per year). */
let lastBirthdayRun = 0;
/** Tests and manual runs: make the next sweep check birthdays now. */
export function resetBirthdayThrottle(): void {
  lastBirthdayRun = 0;
  lastDomainRun = 0;
}

export async function runBookingMaintenance(now = new Date()): Promise<MaintenanceResult> {
  const work = await withPlatformAccess(SYSTEM, async () => {
    const p = platformDb();
    const [holds, queued, refunds, upcoming] = await Promise.all([
      p.booking.findMany({ where: { status: { in: ['HELD', 'PENDING_PAYMENT'] }, holdExpiresAt: { lte: now } }, select: { tenantId: true, id: true }, take: 500 }),
      p.notification.findMany({ where: { status: 'QUEUED', channel: 'WHATSAPP', createdAt: { lt: addMinutes(now, -2), gt: addMinutes(now, -1440) } }, select: { tenantId: true, id: true }, take: 500 }),
      p.refund.findMany({ where: { status: 'PENDING', providerRefundId: null, createdAt: { lt: addMinutes(now, -1) } }, select: { tenantId: true, id: true }, take: 200 }),
      p.booking.findMany({ where: { status: 'CONFIRMED', userId: { not: null }, startAt: { gt: now, lte: addMinutes(now, REMINDER_LEAD_MINUTES) }, confirmedAt: { lt: addMinutes(now, -10) } }, select: { tenantId: true, id: true }, take: 500 }),
    ]);
    // Reminder dedupe: one per booking, ever.
    const sent = upcoming.length
      ? await p.notification.findMany({ where: { templateKey: 'booking_reminder', createdAt: { gt: addMinutes(now, -1440) } }, select: { data: true } })
      : [];
    const done = new Set(sent.map((n) => (n.data as { bookingId?: string } | null)?.bookingId));
    const [warn, over, noShow, links] = await Promise.all([
      p.gameSession.findMany({ where: { status: 'ACTIVE', warningSentAt: null, scheduledEndAt: { gt: now, lte: addMinutes(now, SESSION_WARNING_MINUTES) } }, select: { tenantId: true, id: true }, take: 500 }),
      // A session whose customer has asked for more time is waiting for staff, not running over.
      p.gameSession.findMany({ where: { status: 'ACTIVE', scheduledEndAt: { lt: now }, sessionEvents: { none: { type: 'OVERTIME' } }, extensions: { none: { status: 'REQUESTED' } } }, select: { tenantId: true, id: true }, take: 500 }),
      p.booking.findMany({ where: { status: 'CONFIRMED', checkedInAt: null, startAt: { lt: addMinutes(now, -5) }, tenant: { autoNoShow: true } }, select: { tenantId: true, id: true }, take: 500 }),
      p.payment.findMany({ where: { status: 'CREATED', provider: 'RAZORPAY', providerOrderId: { startsWith: 'plink_' }, createdAt: { lt: addMinutes(now, -2), gt: addMinutes(now, -180) } }, select: { tenantId: true, id: true }, take: 200 }),
    ]);
    const [memExpired, memSoon, entries, waitTenants] = await Promise.all([
      p.userMembership.findMany({ where: { status: 'ACTIVE', endsAt: { lte: now } }, select: { tenantId: true, id: true }, take: 500 }),
      p.userMembership.findMany({ where: { status: 'ACTIVE', endsAt: { gt: now, lte: addMinutes(now, MEMBERSHIP_REMINDER_DAYS * 1440) } }, select: { tenantId: true, id: true }, take: 500 }),
      p.tournamentRegistration.findMany({ where: { status: 'PENDING_PAYMENT', updatedAt: { lt: addMinutes(now, -ENTRY_HOLD_MINUTES) } }, select: { tenantId: true, id: true }, take: 500 }),
      p.waitlist.findMany({ where: { status: { in: ['WAITING', 'NOTIFIED'] } }, distinct: ['tenantId'], select: { tenantId: true } }),
    ]);
    const [soon, timeUp] = await Promise.all([
      p.booking.findMany({ where: { status: { in: ['CONFIRMED', 'CHECKED_IN'] }, sessionReminderAt: null, startAt: { gt: now, lte: addMinutes(now, SESSION_REMINDER_MINUTES) }, gameSession: { is: null } }, select: { tenantId: true, id: true }, take: 500 }),
      p.gameSession.findMany({ where: { status: 'ACTIVE', timeUpAt: null, scheduledEndAt: { lte: now } }, select: { tenantId: true, id: true }, take: 500 }),
    ]);
    const [dueCampaigns, birthdayTenants] = await Promise.all([
      p.campaign.findMany({ where: { status: 'SCHEDULED', scheduledAt: { lte: now } }, select: { tenantId: true, id: true }, take: 50 }),
      now.getTime() - lastBirthdayRun >= 3_600_000 ? p.tenant.findMany({ where: { birthdayOfferPercent: { gt: 0 }, status: { in: ['ACTIVE', 'TRIAL'] } }, select: { id: true } }) : Promise.resolve([] as Array<{ id: string }>),
    ]);
    return { soon, timeUp, holds, queued, refunds, reminders: upcoming.filter((b) => !done.has(b.id)), warn, over, noShow, links, memExpired, memSoon, entries, waitTenants: waitTenants.map((t) => ({ tenantId: t.tenantId, id: t.tenantId })), dueCampaigns, birthdayTenants: birthdayTenants.map((t) => ({ tenantId: t.id, id: t.id })) };
  });
  await forEachTenant(work.holds, (id) => expireHold(id, now), 'holds');
  await forEachTenant(work.queued, (id) => enqueueNotification(id), 'notifications');
  await forEachTenant(work.refunds, (id) => submitRefund(id), 'refunds');
  await forEachTenant(work.reminders, (id) => sendReminder(id), 'reminders');
  let warnings = 0;
  let overtime = 0;
  let noShows = 0;
  await forEachTenant(work.warn, async (id) => (warnings += (await warnSession(id, now)) ? 1 : 0), 'session-warnings');
  await forEachTenant(work.over, async (id) => (overtime += (await flagOvertime(id, now)) ? 1 : 0), 'overtime');
  let sessionReminders = 0;
  let timeUps = 0;
  await forEachTenant(work.soon, async (id) => (sessionReminders += (await sendSessionReminder(id, now)) ? 1 : 0), 'session-reminders');
  await forEachTenant(work.timeUp, async (id) => (timeUps += (await markTimeUp(id, now)) ? 1 : 0), 'time-up');
  await forEachTenant(work.noShow, async (id) => (noShows += (await autoNoShow(id, now)) ? 1 : 0), 'no-shows');
  await forEachTenant(work.links, (id) => checkPaymentLink(id), 'payment-links');
  await forEachTenant(work.memExpired, (id) => expireMembership(id, now), 'memberships');
  let membershipReminders = 0;
  await forEachTenant(work.memSoon, async (id) => (membershipReminders += (await remindMembershipExpiry(id)) ? 1 : 0), 'membership-reminders');
  let tournamentEntries = 0;
  await forEachTenant(work.entries, async (id) => (tournamentEntries += (await expireUnpaidRegistration(id, now)) ? 1 : 0), 'tournament-entries');
  let waitlistNotified = 0;
  await forEachTenant(work.waitTenants, async () => (waitlistNotified += (await processWaitlist(now)).notified), 'waitlist');
  let campaigns = 0;
  await forEachTenant(work.dueCampaigns, async (id) => {
    await sendCampaign(id, now);
    campaigns += 1;
  }, 'campaigns');
  let birthdayOffers = 0;
  if (work.birthdayTenants.length || now.getTime() - lastBirthdayRun >= 3_600_000) lastBirthdayRun = now.getTime();
  await forEachTenant(work.birthdayTenants, async () => (birthdayOffers += await sendBirthdayOffers(now)), 'birthday-offers');
  let billingSuspended = 0;
  try {
    billingSuspended = await runBillingSweep(now);
  } catch (err) {
    logger.error({ err }, 'billing sweep failed');
  }
  let domainsChecked = 0;
  if (now.getTime() - lastDomainRun >= 3_600_000) {
    lastDomainRun = now.getTime();
    try {
      domainsChecked = (await recheckDomains(now)).checked;
    } catch (err) {
      logger.error({ err }, 'domain re-check failed');
    }
  }
  return { sessionReminders, timeUps, campaigns, birthdayOffers, billingSuspended, domainsChecked, expired: work.holds.length, requeued: work.queued.length, refunds: work.refunds.length, reminders: work.reminders.length, warnings, overtime, noShows, paymentLinks: work.links.length, memberships: work.memExpired.length, membershipReminders, tournamentEntries, waitlistNotified };
}

export function startBookingMaintenance(intervalMs = 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runBookingMaintenance();
      if (Object.values(r).some((n) => n > 0)) logger.info(r, 'booking maintenance');
    } catch (err) {
      logger.error({ err: (err as Error).message }, 'booking maintenance sweep failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

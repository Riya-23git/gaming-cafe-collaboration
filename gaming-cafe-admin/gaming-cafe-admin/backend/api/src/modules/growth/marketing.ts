import { randomBytes } from 'node:crypto';
import { addDaysIso, addMinutes, localIsoDate, zonedDayRange } from '@gcs/shared';
import type { CampaignInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { enqueueNotification, notifyCustomer } from '../messaging/notify.js';

/**
 * Marketing over WhatsApp. Rules (spec §13):
 *  - promotional messages go only to customers who gave marketing consent AND opted in to WhatsApp, and are
 *    re-checked at delivery time (consent withdrawn after queueing → SKIPPED);
 *  - only MARKETING-category templates the cafe has registered can be used for campaigns;
 *  - replying STOP withdraws marketing consent (WhatsApp webhook);
 *  - every message is a notifications row with delivery status, retries and logs, like any other message.
 */

const db = () => tenantDb();
const CHUNK = 500;

/** Who can receive promotions at all. */
const consented = { marketingConsent: true, whatsappOptIn: true, status: 'ACTIVE' as const, staff: { is: null } };

export async function campaignAudience(segment: CampaignInput['segment'], days: number | undefined, now = new Date()): Promise<string[]> {
  const since = addMinutes(now, -(days ?? 30) * 1440);
  switch (segment) {
    case 'ALL_CONSENTED':
      return (await db().user.findMany({ where: consented, select: { id: true } })).map((u) => u.id);
    case 'ACTIVE_RECENTLY':
      return (await db().user.findMany({ where: { ...consented, bookings: { some: { status: 'COMPLETED', completedAt: { gte: since } } } }, select: { id: true } })).map((u) => u.id);
    case 'INACTIVE':
      // Visited before, but not in the last N days.
      return (await db().user.findMany({ where: { ...consented, bookings: { some: { status: 'COMPLETED' }, none: { status: { in: ['COMPLETED', 'CONFIRMED', 'IN_PROGRESS', 'CHECKED_IN'] }, startAt: { gte: since } } } }, select: { id: true } })).map((u) => u.id);
    case 'MEMBERS':
      return (await db().user.findMany({ where: { ...consented, userMemberships: { some: { status: 'ACTIVE', startsAt: { lte: now }, endsAt: { gt: now } } } }, select: { id: true } })).map((u) => u.id);
    case 'BIRTHDAY_MONTH': {
      const month = Number(localIsoDate(now, requireTenant().timezone).slice(5, 7));
      const rows = await db().user.findMany({ where: { ...consented, dateOfBirth: { not: null } }, select: { id: true, dateOfBirth: true } });
      return rows.filter((u) => u.dateOfBirth!.getUTCMonth() + 1 === month).map((u) => u.id);
    }
  }
}

async function requireMarketingTemplate(key: string) {
  const t = await db().notificationTemplate.findFirst({ where: { key, channel: 'WHATSAPP', isActive: true } });
  if (!t) throw new AppError('VALIDATION_FAILED', 'Add this template under Message templates first (and get it approved by Meta)', [{ path: 'templateKey', message: 'Unknown template' }]);
  if (t.category !== 'MARKETING') throw new AppError('VALIDATION_FAILED', 'Campaigns must use a MARKETING template', [{ path: 'templateKey', message: 'Not a marketing template' }]);
  return t;
}

export async function createCampaign(input: CampaignInput, staffId: string) {
  await requireMarketingTemplate(input.templateKey);
  if (input.scheduledAt && input.scheduledAt <= new Date()) throw new AppError('VALIDATION_FAILED', 'Schedule it in the future, or send it now', [{ path: 'scheduledAt', message: 'In the past' }]);
  const c = await db().campaign.create({
    data: { tenantId: requireTenantId(), name: input.name, templateKey: input.templateKey, params: input.params, segment: input.segment, segmentDays: input.segmentDays ?? null, status: input.scheduledAt ? 'SCHEDULED' : 'DRAFT', scheduledAt: input.scheduledAt ?? null, createdById: staffId },
  });
  await audit({ action: 'campaign.created', entityType: 'campaign', entityId: c.id, after: { name: c.name, segment: c.segment, scheduledAt: c.scheduledAt } });
  return c;
}

export async function cancelCampaign(id: string) {
  const r = await db().campaign.updateMany({ where: { id, status: { in: ['DRAFT', 'SCHEDULED'] } }, data: { status: 'CANCELLED' } });
  if (!r.count) throw new AppError('CONFLICT', 'Only drafts and scheduled campaigns can be cancelled');
  await audit({ action: 'campaign.cancelled', entityType: 'campaign', entityId: id });
}

/**
 * Sends a campaign: claims it (DRAFT/SCHEDULED → SENDING, so two workers can never send it twice), creates one
 * notification per consenting customer and queues them. Delivery, retries and logs are the normal pipeline.
 */
export async function sendCampaign(id: string, now = new Date()): Promise<{ recipients: number }> {
  const c = await db().campaign.findFirst({ where: { id } });
  if (!c) throw new AppError('NOT_FOUND', 'Campaign not found');
  const claimed = await db().campaign.updateMany({ where: { id, status: { in: ['DRAFT', 'SCHEDULED'] } }, data: { status: 'SENDING', startedAt: now } });
  if (!claimed.count) throw new AppError('CONFLICT', `This campaign is ${c.status.toLowerCase()}`);
  try {
    const template = await requireMarketingTemplate(c.templateKey);
    const audience = await campaignAudience(c.segment, c.segmentDays ?? undefined, now);
    const params = (c.params as string[]) ?? [];
    const tenantId = requireTenantId();
    for (let i = 0; i < audience.length; i += CHUNK) {
      const ids = audience.slice(i, i + CHUNK);
      await db().notification.createMany({
        data: ids.map((userId) => ({ tenantId, userId, channel: 'WHATSAPP' as const, templateKey: template.key, title: c.name.slice(0, 200), body: params.join(' | ').slice(0, 1000), data: { params, campaignId: c.id }, status: 'QUEUED' as const, campaignId: c.id })),
      });
    }
    const queued = await db().notification.findMany({ where: { campaignId: c.id, status: 'QUEUED' }, select: { id: true } });
    for (const n of queued) {
      // The sweep re-queues anything Redis drops, so a failure here is not fatal.
      await enqueueNotification(n.id).catch((err: unknown) => logger.warn({ err: (err as Error).message, notificationId: n.id }, 'campaign message enqueue failed; sweep will retry'));
    }
    await db().campaign.update({ where: { id }, data: { status: 'SENT', completedAt: new Date(), recipientCount: audience.length } });
    await audit({ action: 'campaign.sent', entityType: 'campaign', entityId: id, after: { recipients: audience.length } });
    return { recipients: audience.length };
  } catch (err) {
    await db().campaign.update({ where: { id }, data: { status: 'DRAFT', startedAt: null } });
    throw err;
  }
}

export async function campaignStats(id: string) {
  const groups = await db().notification.groupBy({ by: ['status'], where: { campaignId: id }, _count: { _all: true } });
  return Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Record<string, number>;
}

/* ---------------------------------------------------------------- birthday offers --------------------------------- */

/**
 * Birthday offers (when the cafe turns them on): on a consenting customer's birthday, a personal single-use coupon
 * is created and sent on WhatsApp. Once per customer per year (`users.birthday_offer_year`, conditional update).
 */
export async function sendBirthdayOffers(now = new Date()): Promise<number> {
  const { birthdayOfferPercent: percent, birthdayOfferValidDays: validDays } = requireTenant().growth;
  if (!percent) return 0;
  const tz = requireTenant().timezone;
  const today = localIsoDate(now, tz);
  const year = Number(today.slice(0, 4));
  const md = today.slice(5);
  const candidates = await db().user.findMany({ where: { ...consented, dateOfBirth: { not: null }, OR: [{ birthdayOfferYear: null }, { birthdayOfferYear: { not: year } }] }, select: { id: true, name: true, dateOfBirth: true } });
  let sent = 0;
  for (const u of candidates.filter((x) => x.dateOfBirth!.toISOString().slice(5, 10) === md)) {
    const took = await db().user.updateMany({ where: { id: u.id, OR: [{ birthdayOfferYear: null }, { birthdayOfferYear: { not: year } }] }, data: { birthdayOfferYear: year } });
    if (!took.count) continue;
    const code = `BDAY${randomBytes(4).toString('hex').toUpperCase()}`;
    const validTo = zonedDayRange(addDaysIso(today, validDays - 1), tz).end;
    await db().coupon.create({ data: { tenantId: requireTenantId(), code, description: `Birthday offer for ${u.name ?? 'you'}`, type: 'PERCENT', value: String(percent), usageLimit: 1, perUserLimit: 1, validFrom: now, validTo, userId: u.id } });
    await notifyCustomer({ userId: u.id, templateKey: 'birthday_offer', params: [u.name ?? 'gamer', String(percent), code, addDaysIso(today, validDays - 1)], title: 'Happy birthday!', data: { code } });
    sent += 1;
  }
  if (sent) await audit({ action: 'marketing.birthday_offers', entityType: 'coupon', after: { sent, percent } });
  return sent;
}

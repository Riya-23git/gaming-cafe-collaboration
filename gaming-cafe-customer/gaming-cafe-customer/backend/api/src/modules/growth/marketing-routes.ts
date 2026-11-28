import { Router } from 'express';
import { CAMPAIGN_SEGMENTS, campaignSchema, messageTemplateSchema, messageTemplateUpdateSchema } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { sendOk } from '../../http/response.js';
import { requireTenantId } from '../../tenancy/context.js';
import { requireFeature } from '../../tenancy/plan.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { idParam, plain } from '../admin/crud.js';
import { campaignAudience, campaignStats, cancelCampaign, createCampaign, sendCampaign } from './marketing.js';

/** Cafe Admin: WhatsApp message templates and marketing campaigns. */
export const marketingRouter: Router = Router();
const db = () => tenantDb();

// ---------------------------------------------------------------- message templates
marketingRouter.get('/message-templates', requirePermission('integrations:manage'), async (_req, res) => {
  sendOk(res, plain(await db().notificationTemplate.findMany({ where: { channel: 'WHATSAPP' }, orderBy: [{ category: 'asc' }, { key: 'asc' }] })));
});

marketingRouter.post('/message-templates', requirePermission('integrations:manage'), async (req, res) => {
  const body = messageTemplateSchema.parse(req.body);
  const variables = [...new Set([...body.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  try {
    const t = await db().notificationTemplate.create({ data: { tenantId: requireTenantId(), key: body.key, channel: 'WHATSAPP', locale: body.locale, category: body.category, body: body.body, providerTemplateName: body.providerTemplateName ?? body.key, isActive: body.isActive, variables: variables.map((v) => `param${v}`) } });
    await audit({ action: 'template.created', entityType: 'notification_template', entityId: t.id, after: { key: t.key, category: t.category } });
    sendOk(res, plain(t), undefined, 201);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AppError('CONFLICT', 'A template with this name and language already exists', [{ path: 'key', message: 'Taken' }]);
    throw e;
  }
});

marketingRouter.put('/message-templates/:id', requirePermission('integrations:manage'), async (req, res) => {
  const body = messageTemplateUpdateSchema.parse(req.body);
  const t = await db().notificationTemplate.findFirst({ where: { id: idParam(req) } });
  if (!t) throw new AppError('NOT_FOUND', 'Template not found');
  if (t.category === 'AUTHENTICATION') throw new AppError('FORBIDDEN', 'The OTP template is managed by the platform');
  const updated = await db().notificationTemplate.update({ where: { id: t.id }, data: body });
  await audit({ action: 'template.updated', entityType: 'notification_template', entityId: t.id, before: { body: t.body, category: t.category }, after: body });
  sendOk(res, plain(updated));
});

// ---------------------------------------------------------------- campaigns
// Guards are per route: a router-level .use() here would also run for every other admin route mounted after it.
const campaigns = Router();
const guard = [requireFeature('marketingCampaigns'), requirePermission('customer:manage')];

campaigns.get('/campaigns', ...guard, async (_req, res) => {
  const rows = await db().campaign.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  const withStats = await Promise.all(rows.map(async (c) => ({ ...(plain(c) as object), stats: c.status === 'SENT' || c.status === 'SENDING' ? await campaignStats(c.id) : {} })));
  sendOk(res, withStats);
});

/** How many customers would receive it (consenting customers in the segment). */
campaigns.post('/campaigns/audience', ...guard, async (req, res) => {
  const body = z.object({ segment: z.enum(CAMPAIGN_SEGMENTS), segmentDays: z.coerce.number().int().min(1).max(365).optional() }).parse(req.body);
  const ids = await campaignAudience(body.segment, body.segmentDays);
  const totalCustomers = await db().user.count({ where: { staff: { is: null }, status: 'ACTIVE' } });
  sendOk(res, { recipients: ids.length, totalCustomers });
});

campaigns.post('/campaigns', ...guard, async (req, res) => {
  const c = await createCampaign(campaignSchema.parse(req.body), currentStaff().staffId);
  sendOk(res, plain(c), undefined, 201);
});

campaigns.post('/campaigns/:id/send', ...guard, async (req, res) => {
  sendOk(res, await sendCampaign(idParam(req)));
});

campaigns.post('/campaigns/:id/cancel', ...guard, async (req, res) => {
  await cancelCampaign(idParam(req));
  sendOk(res, { status: 'CANCELLED' });
});

campaigns.get('/campaigns/:id', ...guard, async (req, res) => {
  const c = await db().campaign.findFirst({ where: { id: idParam(req) } });
  if (!c) throw new AppError('NOT_FOUND', 'Campaign not found');
  sendOk(res, { ...(plain(c) as object), stats: await campaignStats(c.id) });
});

marketingRouter.use(campaigns);

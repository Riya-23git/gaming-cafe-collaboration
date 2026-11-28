import { Router, type Request } from 'express';
import { z } from 'zod';
import { CONTENT_KEYS, schemaForContentKey } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireContext, requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff } from '../auth/middleware.js';

/**
 * Website content (CMS). Each block has a draft and a published version per language.
 * Saving validates the draft with the block's schema; publishing copies draft → published and
 * bumps the version. The public site only ever reads published content.
 */
export const contentRouter: Router = Router();

function keyAndLocale(req: Request) {
  const key = z.enum(CONTENT_KEYS).parse(req.params.key);
  const locale = z.enum(['en', 'ta']).default('en').parse(req.query.locale);
  if (!requireTenant().supportedLocales.includes(locale)) throw new AppError('VALIDATION_FAILED', 'Enable this language in Cafe settings first');
  return { key, locale };
}

/** Branding is owner-level; other blocks need content:manage. */
function assertCanEdit(key: string) {
  const p = requireContext().principal;
  const need = key === 'branding' ? 'branding:manage' : 'content:manage';
  if (p.kind !== 'staff' || !p.permissions.includes(need)) throw new AppError('FORBIDDEN', 'You do not have permission to edit this section', { missing: [need] });
}

contentRouter.get('/content', async (_req, res) => {
  const p = currentStaff();
  if (!p.permissions.includes('content:manage') && !p.permissions.includes('branding:manage')) throw new AppError('FORBIDDEN', 'No access to website content');
  const rows = await tenantDb().siteContent.findMany({ select: { key: true, locale: true, version: true, publishedAt: true, draft: true, published: true, updatedAt: true } });
  sendOk(
    res,
    CONTENT_KEYS.map((key) => ({
      key,
      locales: Object.fromEntries(
        requireTenant().supportedLocales.map((locale) => {
          const r = rows.find((x) => x.key === key && x.locale === locale);
          return [locale, r ? { exists: true, version: r.version, publishedAt: r.publishedAt?.toISOString() ?? null, unpublishedChanges: JSON.stringify(r.draft) !== JSON.stringify(r.published), updatedAt: r.updatedAt.toISOString() } : { exists: false }];
        }),
      ),
    })),
  );
});

contentRouter.get('/content/:key', async (req, res) => {
  const { key, locale } = keyAndLocale(req);
  assertCanEdit(key);
  const row = await tenantDb().siteContent.findFirst({ where: { key, locale } });
  sendOk(res, row ? { key, locale, draft: row.draft, published: row.published, version: row.version, publishedAt: row.publishedAt?.toISOString() ?? null } : { key, locale, draft: null, published: null, version: 0, publishedAt: null });
});

contentRouter.put('/content/:key', async (req, res) => {
  const { key, locale } = keyAndLocale(req);
  assertCanEdit(key);
  const schema = schemaForContentKey(key)!;
  const draft = schema.parse(req.body) as object;
  const db = tenantDb();
  const existing = await db.siteContent.findFirst({ where: { key, locale } });
  const staffId = currentStaff().staffId;
  const row = existing
    ? await db.siteContent.update({ where: { id: existing.id }, data: { draft, updatedById: staffId } })
    : await db.siteContent.create({ data: { tenantId: requireTenantId(), key, locale, draft, updatedById: staffId } });
  await audit({ action: 'content.draft_saved', entityType: 'site_content', entityId: row.id, after: { key, locale } });
  sendOk(res, { key, locale, draft: row.draft, published: row.published, version: row.version, publishedAt: row.publishedAt?.toISOString() ?? null });
});

contentRouter.post('/content/:key/publish', async (req, res) => {
  const { key, locale } = keyAndLocale(req);
  assertCanEdit(key);
  const db = tenantDb();
  const row = await db.siteContent.findFirst({ where: { key, locale } });
  if (!row) throw new AppError('NOT_FOUND', 'Nothing to publish yet');
  // Re-validate in case the schema evolved since the draft was saved.
  const draft = schemaForContentKey(key)!.parse(row.draft) as object;
  const updated = await db.siteContent.update({ where: { id: row.id }, data: { published: draft, draft, version: { increment: 1 }, publishedAt: new Date(), updatedById: currentStaff().staffId } });
  await audit({ action: 'content.published', entityType: 'site_content', entityId: row.id, before: row.published, after: draft });
  sendOk(res, { key, locale, version: updated.version, publishedAt: updated.publishedAt?.toISOString() ?? null });
});

contentRouter.post('/content/:key/discard', async (req, res) => {
  const { key, locale } = keyAndLocale(req);
  assertCanEdit(key);
  const db = tenantDb();
  const row = await db.siteContent.findFirst({ where: { key, locale } });
  if (!row?.published) throw new AppError('CONFLICT', 'There is no published version to go back to');
  await db.siteContent.update({ where: { id: row.id }, data: { draft: row.published } });
  sendOk(res, { key, locale, draft: row.published });
});

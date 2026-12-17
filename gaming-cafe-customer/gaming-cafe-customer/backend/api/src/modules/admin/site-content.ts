import { Router } from 'express';
import { z } from 'zod';
import { blogPostSchema, enquiryStatusSchema, eventPackageSchema, galleryItemSchema, listQuery, membershipPlanSchema, reviewModerateSchema, tournamentSchema, type BlogPostInput, type TournamentInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireContext } from '../../tenancy/context.js';
import { assertOwned } from '../../tenancy/ownership.js';
import { requireFeature } from '../../tenancy/plan.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { requirePermission } from '../auth/middleware.js';
import { crudRouter, idParam, plain } from './crud.js';

/** Website-facing content managed in Cafe Admin: gallery, blog, tournaments, events, memberships, reviews, enquiries. */
export const siteContentRouter: Router = Router();
const date = (v: string | null | undefined) => (v ? new Date(v) : null);
const staffId = () => {
  const p = requireContext().principal;
  return p.kind === 'staff' ? p.staffId : null;
};

siteContentRouter.use(
  crudRouter({
    path: '/gallery',
    delegate: 'galleryItem',
    entity: 'gallery_item',
    view: 'content:manage',
    manage: 'content:manage',
    schema: galleryItemSchema,
    searchFields: ['title', 'altText'],
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
    beforeWrite: async (i) => assertOwned(tenantDb(), 'branch', [i.branchId]),
    toData: (i) => ({ ...i, branchId: i.branchId ?? null }),
  }),
);

siteContentRouter.use(
  crudRouter<BlogPostInput>({
    path: '/blog',
    delegate: 'blogPost',
    entity: 'blog_post',
    view: 'content:manage',
    manage: 'content:manage',
    schema: blogPostSchema,
    searchFields: ['title'],
    orderBy: [{ createdAt: 'desc' }],
    toData: async (i) => ({ ...i, coverImageUrl: i.coverImageUrl ?? null, authorStaffId: staffId() }),
    afterWrite: async (row, i) => {
      // First publish stamps publishedAt; it is preserved on later edits.
      if (i.status === 'PUBLISHED' && !row.publishedAt) await tenantDb().blogPost.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
    },
  }),
);

siteContentRouter.use(
  '/tournaments',
  requireFeature('tournaments'),
  crudRouter<TournamentInput>({
    path: '',
    delegate: 'tournament',
    entity: 'tournament',
    view: 'content:manage',
    manage: 'content:manage',
    schema: tournamentSchema,
    searchFields: ['title'],
    orderBy: [{ startsAt: 'desc' }],
    include: { game: { select: { title: true } }, branch: { select: { name: true } } },
    beforeWrite: async (i) => {
      await assertOwned(tenantDb(), 'game', [i.gameId]);
      await assertOwned(tenantDb(), 'branch', [i.branchId]);
    },
    toData: (i) => ({
      ...i,
      gameId: i.gameId ?? null,
      branchId: i.branchId ?? null,
      bannerUrl: i.bannerUrl ?? null,
      registrationOpensAt: date(i.registrationOpensAt),
      registrationClosesAt: new Date(i.registrationClosesAt),
      startsAt: new Date(i.startsAt),
      endsAt: date(i.endsAt),
    }),
  }),
);

siteContentRouter.use(
  crudRouter({
    path: '/event-packages',
    delegate: 'eventPackage',
    entity: 'event_package',
    view: 'content:manage',
    manage: 'content:manage',
    schema: eventPackageSchema,
    searchFields: ['title'],
    orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }],
    archive: true,
    toData: (i) => ({ ...i, minGuests: i.minGuests ?? null, maxGuests: i.maxGuests ?? null, durationMinutes: i.durationMinutes ?? null }),
  }),
);

siteContentRouter.use(
  '/membership-plans',
  requireFeature('memberships'),
  crudRouter({
    path: '',
    delegate: 'membershipPlan',
    entity: 'membership_plan',
    view: 'dashboard:view',
    manage: 'pricing:manage',
    schema: membershipPlanSchema,
    searchFields: ['name'],
    orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }],
    archive: true,
    decimals: { discountPercent: 2, includedHours: 2 },
    // ?kind=pass lists game passes only, ?kind=plan memberships only (the two admin pages share this API).
    extraWhere: (req) => (req.query.kind === 'pass' ? { isGamePass: true } : req.query.kind === 'plan' ? { isGamePass: false } : {}),
    toData: (i) => ({ ...i, discountPercent: i.discountPercent.toFixed(2), includedHours: i.includedHours.toFixed(2) }),
  }),
);

// ---------- Game pass requests ("Use game pass" on the website) ----------
siteContentRouter.get('/game-pass-requests', requirePermission('customer:view'), async (req, res) => {
  const q = listQuery.extend({ status: z.enum(['NEW', 'CONTACTED', 'CONVERTED', 'CLOSED']).optional() }).parse(req.query);
  const where = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { OR: [{ name: { contains: q.q } }, { phone: { contains: q.q } }] } : {}) };
  const db = tenantDb();
  const [rows, total] = await Promise.all([
    db.gamePassRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { membershipPlan: { select: { name: true } } } }),
    db.gamePassRequest.count({ where }),
  ]);
  sendOk(res, plain(rows), { page: q.page, pageSize: q.pageSize, total });
});

siteContentRouter.put('/game-pass-requests/:id/status', requirePermission('customer:manage'), async (req, res) => {
  const id = idParam(req);
  const { status } = enquiryStatusSchema.parse(req.body);
  const db = tenantDb();
  if (!(await db.gamePassRequest.findFirst({ where: { id } }))) throw new AppError('NOT_FOUND', 'Request not found');
  await db.gamePassRequest.update({ where: { id }, data: { status } });
  await audit({ action: 'game_pass_request.status_changed', entityType: 'game_pass_request', entityId: id, after: { status } });
  sendOk(res, { id, status });
});

// ---------- Enquiries ----------
siteContentRouter.get('/enquiries', requirePermission('customer:view'), async (req, res) => {
  const q = listQuery.extend({ status: z.enum(['NEW', 'CONTACTED', 'CONVERTED', 'CLOSED']).optional() }).parse(req.query);
  const where = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { OR: [{ name: { contains: q.q } }, { phone: { contains: q.q } }] } : {}) };
  const db = tenantDb();
  const [rows, total] = await Promise.all([
    db.eventEnquiry.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { eventPackage: { select: { title: true } }, branch: { select: { name: true } } } }),
    db.eventEnquiry.count({ where }),
  ]);
  sendOk(res, plain(rows), { page: q.page, pageSize: q.pageSize, total });
});

siteContentRouter.put('/enquiries/:id/status', requirePermission('customer:manage'), async (req, res) => {
  const id = idParam(req);
  const { status } = enquiryStatusSchema.parse(req.body);
  const db = tenantDb();
  if (!(await db.eventEnquiry.findFirst({ where: { id } }))) throw new AppError('NOT_FOUND', 'Enquiry not found');
  await db.eventEnquiry.update({ where: { id }, data: { status, assignedToId: staffId() } });
  await audit({ action: 'enquiry.status_changed', entityType: 'event_enquiry', entityId: id, after: { status } });
  sendOk(res, { id, status });
});

// ---------- Reviews moderation ----------
siteContentRouter.get('/reviews', requirePermission('content:manage'), async (req, res) => {
  const status = z.enum(['PENDING', 'PUBLISHED', 'REJECTED']).optional().parse(req.query.status);
  const rows = await tenantDb().review.findMany({
    where: status ? { status } : {},
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { user: { select: { name: true, phone: true } }, booking: { select: { bookingNumber: true, startAt: true } } },
  });
  sendOk(res, plain(rows));
});

siteContentRouter.put('/reviews/:id', requirePermission('content:manage'), async (req, res) => {
  const id = idParam(req);
  const { status } = reviewModerateSchema.parse(req.body);
  const db = tenantDb();
  const r = await db.review.findFirst({ where: { id } });
  if (!r) throw new AppError('NOT_FOUND', 'Review not found');
  // Moderation can publish or hide a review; it can never edit what the customer wrote.
  await db.review.update({ where: { id }, data: { status, moderatedById: staffId(), publishedAt: status === 'PUBLISHED' ? (r.publishedAt ?? new Date()) : null } });
  await audit({ action: `review.${status.toLowerCase()}`, entityType: 'review', entityId: id });
  sendOk(res, { id, status });
});

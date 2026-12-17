import { Router } from 'express';
import { z } from 'zod';
import { availabilityQuerySchema, cuidId, enquirySchema, gamePassRequestSchema } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireTenantId } from '../../tenancy/context.js';
import { assertOwned } from '../../tenancy/ownership.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { plain } from '../admin/crud.js';
import { audit } from '../audit/audit.js';
import { daySchedule, liveBoard, searchAvailability } from '../booking/availability.js';

/** Public website content endpoints (tenant host, no auth). Only published / active records are exposed. */
export const publicContentRouter: Router = Router();

const short = (s: string) => z.string().max(40).parse(s);

publicContentRouter.get('/branches', async (_req, res) => {
  const rows = await tenantDb().branch.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true, slug: true, addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true, latitude: true, longitude: true, phone: true, whatsapp: true, email: true, googleMapsUrl: true, openingHours: true },
  });
  sendOk(res, plain(rows, { latitude: 6, longitude: 6 }));
});

publicContentRouter.get('/stations/:id', async (req, res) => {
  const s = await tenantDb().station.findFirst({
    where: { id: cuidId.parse(req.params.id), isActive: true, branch: { isActive: true } },
    include: {
      branch: { select: { id: true, name: true, city: true } },
      stationGames: { where: { game: { isActive: true } }, select: { game: { select: { id: true, title: true, slug: true, genre: true, coverImageUrl: true } } } },
    },
  });
  if (!s) throw new AppError('NOT_FOUND', 'Station not found');
  const { stationGames, ...rest } = s;
  sendOk(res, { ...(plain(rest, { screenSizeInches: 1 }) as object), games: stationGames.map((g) => g.game) });
});

publicContentRouter.get('/pricing', async (_req, res) => {
  const db = tenantDb();
  const [stations, rules, memberships] = await Promise.all([
    db.station.findMany({ where: { isActive: true, branch: { isActive: true } }, select: { consoleType: true, basePricePerHour: true, maxPlayers: true } }),
    db.pricingRule.findMany({
      where: { isActive: true, OR: [{ validTo: null }, { validTo: { gt: new Date() } }] },
      orderBy: [{ priority: 'desc' }],
      select: { id: true, name: true, consoleType: true, dayType: true, startMinute: true, endMinute: true, pricePerHour: true, extraPlayerPerHour: true, minPlayers: true, maxPlayers: true, validFrom: true, validTo: true },
    }),
    db.membershipPlan.findMany({ where: { isActive: true, showOnSite: true }, orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }], omit: { passKey: true } }),
  ]);
  const byConsole = new Map<string, { consoleType: string; from: number; to: number; stations: number; maxPlayers: number }>();
  for (const s of stations) {
    const p = Number(s.basePricePerHour);
    const cur = byConsole.get(s.consoleType) ?? { consoleType: s.consoleType, from: p, to: p, stations: 0, maxPlayers: 0 };
    cur.from = Math.min(cur.from, p);
    cur.to = Math.max(cur.to, p);
    cur.stations += 1;
    cur.maxPlayers = Math.max(cur.maxPlayers, s.maxPlayers);
    byConsole.set(s.consoleType, cur);
  }
  sendOk(res, {
    consoles: [...byConsole.values()].map((c) => ({ ...c, from: c.from.toFixed(2), to: c.to.toFixed(2) })),
    rules: plain(rules),
    memberships: plain(memberships),
  });
});

publicContentRouter.get('/menu', async (_req, res) => {
  const cats = await tenantDb().menuCategory.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      slug: true,
      menuItems: {
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, description: true, imageUrl: true, price: true, isVeg: true, isAvailable: true, trackInventory: true, stockQuantity: true },
      },
    },
  });
  // Items tracked at zero stock are shown as unavailable; stock counts themselves are not public.
  sendOk(
    res,
    cats
      .filter((c) => c.menuItems.length)
      .map((c) => ({ ...c, menuItems: c.menuItems.map(({ trackInventory, stockQuantity, ...i }) => ({ ...(plain(i) as object), isAvailable: i.isAvailable && (!trackInventory || stockQuantity > 0) })) })),
  );
});

publicContentRouter.get('/memberships', async (_req, res) => {
  sendOk(res, plain(await tenantDb().membershipPlan.findMany({ where: { isActive: true, showOnSite: true }, orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }], omit: { passKey: true } })));
});

const PUBLIC_TOURNAMENT = ['PUBLISHED', 'REGISTRATION_CLOSED', 'ONGOING', 'COMPLETED'] as const;
const tournamentSelect = {
  id: true, title: true, slug: true, bannerUrl: true, description: true, format: true, teamSize: true, entryFee: true, prizeInfo: true, maxSlots: true, registeredCount: true, registrationOpensAt: true, registrationClosesAt: true, startsAt: true, endsAt: true, status: true,
  game: { select: { title: true, slug: true } },
  branch: { select: { name: true, city: true, addressLine1: true } },
} as const;

publicContentRouter.get('/tournaments', async (_req, res) => {
  const since = new Date(Date.now() - 60 * 86_400_000);
  const rows = await tenantDb().tournament.findMany({ where: { status: { in: [...PUBLIC_TOURNAMENT] }, startsAt: { gte: since } }, orderBy: { startsAt: 'asc' }, select: tournamentSelect, take: 50 });
  sendOk(res, plain(rows));
});

publicContentRouter.get('/tournaments/:slug', async (req, res) => {
  const t = await tenantDb().tournament.findFirst({ where: { slug: short(req.params.slug), status: { in: [...PUBLIC_TOURNAMENT] } }, select: { ...tournamentSelect, rules: true } });
  if (!t) throw new AppError('NOT_FOUND', 'Tournament not found');
  sendOk(res, plain(t));
});

publicContentRouter.get('/events', async (_req, res) => {
  sendOk(res, plain(await tenantDb().eventPackage.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { priceFrom: 'asc' }] })));
});

publicContentRouter.post('/enquiries', rateLimit({ name: 'enquiry', limit: 5, windowSeconds: 3600, onRedisError: 'closed' }), async (req, res) => {
  const body = enquirySchema.parse(req.body);
  const db = tenantDb();
  await assertOwned(db, 'eventPackage', [body.eventPackageId]);
  await assertOwned(db, 'branch', [body.branchId]);
  const row = await db.eventEnquiry.create({
    data: {
      tenantId: requireTenantId(),
      eventPackageId: body.eventPackageId ?? null,
      branchId: body.branchId ?? null,
      name: body.name,
      phone: body.phone,
      email: body.email ?? null,
      preferredDate: body.preferredDate ? new Date(`${body.preferredDate}T00:00:00Z`) : null,
      guests: body.guests ?? null,
      message: body.message,
    },
  });
  const managers = await db.staff.findMany({ where: { isActive: true, role: { in: ['OWNER', 'MANAGER'] } }, select: { id: true } });
  if (managers.length) {
    await db.notification.createMany({
      data: managers.map((m) => ({ tenantId: requireTenantId(), staffId: m.id, channel: 'IN_APP' as const, templateKey: 'event_enquiry', title: `New event enquiry from ${body.name}`, body: `${body.guests ?? '?'} guests · ${body.preferredDate ?? 'date flexible'} · ${body.phone}`, data: { enquiryId: row.id }, status: 'SENT' as const })),
    });
  }
  await audit({ action: 'enquiry.received', entityType: 'event_enquiry', entityId: row.id });
  sendOk(res, { received: true }, undefined, 201);
});

/** "Use game pass": name + mobile for a pass shown on the website; the owner and managers get a notification. */
publicContentRouter.post('/game-pass-requests', rateLimit({ name: 'game-pass-request', limit: 5, windowSeconds: 3600, onRedisError: 'closed' }), async (req, res) => {
  const body = gamePassRequestSchema.parse(req.body);
  const db = tenantDb();
  const plan = await db.membershipPlan.findFirst({ where: { id: body.planId, isGamePass: true, isActive: true, showOnSite: true }, select: { id: true, name: true } });
  if (!plan) throw new AppError('NOT_FOUND', 'This game pass is not available');
  const row = await db.gamePassRequest.create({ data: { tenantId: requireTenantId(), membershipPlanId: plan.id, name: body.name, phone: body.phone } });
  const managers = await db.staff.findMany({ where: { isActive: true, role: { in: ['OWNER', 'MANAGER'] } }, select: { id: true } });
  if (managers.length) {
    await db.notification.createMany({
      data: managers.map((m) => ({ tenantId: requireTenantId(), staffId: m.id, channel: 'IN_APP' as const, templateKey: 'game_pass_request', title: `Game pass request from ${body.name}`, body: `${plan.name} · ${body.phone}`, data: { gamePassRequestId: row.id }, status: 'SENT' as const })),
    });
  }
  await audit({ action: 'game_pass.requested', entityType: 'game_pass_request', entityId: row.id });
  sendOk(res, { received: true }, undefined, 201);
});

publicContentRouter.get('/gallery', async (req, res) => {
  const category = z.enum(['INTERIOR', 'STATIONS', 'TOURNAMENTS', 'EVENTS', 'CUSTOMERS']).optional().parse(req.query.category);
  const rows = await tenantDb().galleryItem.findMany({ where: { isPublished: true, ...(category ? { category } : {}) }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }], select: { id: true, category: true, title: true, altText: true, imageUrl: true }, take: 120 });
  sendOk(res, rows);
});

/** Only published reviews of real bookings. Names are shortened ("Priya S.") for privacy. */
publicContentRouter.get('/reviews', async (_req, res) => {
  const db = tenantDb();
  const where = { status: 'PUBLISHED' as const };
  const [rows, agg] = await Promise.all([
    db.review.findMany({ where, orderBy: { publishedAt: 'desc' }, take: 24, select: { id: true, rating: true, comment: true, publishedAt: true, user: { select: { name: true, avatarUrl: true } } } }),
    db.review.aggregate({ where, _avg: { rating: true }, _count: { _all: true } }),
  ]);
  const shortName = (n: string | null) => {
    if (!n) return 'Verified customer';
    const [first, ...rest] = n.trim().split(/\s+/);
    return rest.length ? `${first} ${rest[rest.length - 1]![0]}.` : first!;
  };
  sendOk(res, {
    count: agg._count._all,
    average: agg._avg.rating ? Number(agg._avg.rating.toFixed(1)) : null,
    items: rows.map((r) => ({ id: r.id, rating: r.rating, comment: r.comment, date: r.publishedAt?.toISOString() ?? null, name: shortName(r.user.name), avatarUrl: r.user.avatarUrl })),
  });
});

const blogQuery = z.object({ q: z.string().trim().max(80).optional(), category: z.string().trim().max(80).optional(), locale: z.enum(['en', 'ta']).optional(), page: z.coerce.number().int().min(1).default(1) });
publicContentRouter.get('/blog', async (req, res) => {
  const q = blogQuery.parse(req.query);
  const where = {
    status: 'PUBLISHED' as const,
    publishedAt: { lte: new Date() },
    ...(q.locale ? { locale: q.locale } : {}),
    ...(q.category ? { category: q.category } : {}),
    ...(q.q ? { OR: [{ title: { contains: q.q } }, { excerpt: { contains: q.q } }] } : {}),
  };
  const db = tenantDb();
  const [rows, total, cats] = await Promise.all([
    db.blogPost.findMany({ where, orderBy: { publishedAt: 'desc' }, skip: (q.page - 1) * 12, take: 12, select: { id: true, slug: true, title: true, excerpt: true, coverImageUrl: true, category: true, authorName: true, publishedAt: true, locale: true } }),
    db.blogPost.count({ where }),
    db.blogPost.groupBy({ by: ['category'], where: { status: 'PUBLISHED' }, _count: true }),
  ]);
  sendOk(res, { items: plain(rows), categories: cats.filter((c) => c.category).map((c) => ({ name: c.category, count: c._count })) }, { page: q.page, pageSize: 12, total });
});

publicContentRouter.get('/blog/:slug', async (req, res) => {
  const post = await tenantDb().blogPost.findFirst({ where: { slug: short(req.params.slug), status: 'PUBLISHED', publishedAt: { lte: new Date() } } });
  if (!post) throw new AppError('NOT_FOUND', 'Post not found');
  const { authorStaffId: _a, ...rest } = post;
  sendOk(res, plain(rest));
});

publicContentRouter.get('/availability', rateLimit({ name: 'availability', limit: 120, windowSeconds: 60, onRedisError: 'open' }), async (req, res) => {
  const q = availabilityQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await searchAvailability(q));
});

/** One day's busy times per station, for the booking page timeline (read only). */
const scheduleQuerySchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), branchId: cuidId.optional() });
publicContentRouter.get('/schedule', rateLimit({ name: 'schedule', limit: 120, windowSeconds: 60, onRedisError: 'open' }), async (req, res) => {
  const q = scheduleQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await daySchedule(q));
});

publicContentRouter.get('/live', async (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=15');
  sendOk(res, await liveBoard());
});

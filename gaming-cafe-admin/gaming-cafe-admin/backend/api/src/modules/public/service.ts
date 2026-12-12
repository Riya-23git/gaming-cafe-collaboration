import type { BrandingContent, ConsoleType, PublicBranchSummary, PublicSiteBootstrap } from '@gcs/types';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';

/** Content keys exposed on the public site. Draft content is never returned. */
const PUBLIC_CONTENT_KEYS = ['hero', 'facilities', 'priceList', 'stats', 'experience', 'offers', 'contact', 'social', 'seo', 'footer', 'faq', 'policies.privacy', 'policies.terms', 'policies.refund'];

export async function getSiteBootstrap(locale: string): Promise<PublicSiteBootstrap> {
  const tenant = requireTenant();
  const db = tenantDb();
  const effectiveLocale = tenant.supportedLocales.includes(locale) ? locale : tenant.defaultLocale;

  const now = new Date();
  const [branches, content, counts] = await Promise.all([
    db.branch.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, slug: true, name: true, city: true, addressLine1: true, phone: true, whatsapp: true },
    }),
    db.siteContent.findMany({
      where: { key: { in: [...PUBLIC_CONTENT_KEYS, 'branding'] }, locale: { in: [effectiveLocale, tenant.defaultLocale] }, publishedAt: { not: null } },
      select: { key: true, locale: true, published: true },
    }),
    // Which optional sections have real, public records — the site hides navigation to empty ones.
    Promise.all([
      db.tournament.count({ where: { status: { in: ['PUBLISHED', 'REGISTRATION_CLOSED', 'ONGOING', 'COMPLETED'] }, startsAt: { gte: new Date(now.getTime() - 60 * 86_400_000) } } }),
      db.eventPackage.count({ where: { isActive: true } }),
      db.galleryItem.count({ where: { isPublished: true } }),
      db.blogPost.count({ where: { status: 'PUBLISHED', publishedAt: { lte: now } } }),
      db.menuItem.count({ where: { isActive: true, category: { isActive: true } } }),
      db.membershipPlan.count({ where: { isActive: true } }),
      db.review.count({ where: { status: 'PUBLISHED' } }),
      db.game.count({ where: { isActive: true } }),
    ]),
  ]);
  const [tournaments, events, gallery, blog, menu, memberships, reviews, games] = counts;

  // Prefer the requested locale, fall back to the tenant default per key.
  const byKey = new Map<string, unknown>();
  for (const row of content) if (row.locale !== effectiveLocale) byKey.set(row.key, row.published);
  for (const row of content) if (row.locale === effectiveLocale) byKey.set(row.key, row.published);
  const branding = (byKey.get('branding') as BrandingContent | undefined) ?? null;
  byKey.delete('branding');

  return {
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      status: tenant.status,
      timezone: tenant.timezone,
      currency: tenant.currency,
      defaultLocale: tenant.defaultLocale,
      supportedLocales: tenant.supportedLocales,
      booking: {
        slotIncrementMinutes: tenant.booking.slotIncrementMinutes,
        minBookingMinutes: tenant.booking.minBookingMinutes,
        maxBookingMinutes: tenant.booking.maxBookingMinutes,
        maxAdvanceDays: tenant.booking.maxAdvanceDays,
      },
      features: { memberships: Boolean(tenant.plan?.features?.memberships), tournaments: Boolean(tenant.plan?.features?.tournaments) },
    },
    branding,
    branches: branches satisfies PublicBranchSummary[],
    content: Object.fromEntries(byKey),
    sections: { tournaments: tournaments > 0, events: events > 0, gallery: gallery > 0, blog: blog > 0, menu: menu > 0, memberships: memberships > 0, reviews: reviews > 0, games: games > 0 },
  };
}

export async function listPublicStations(filter: { branchId?: string; consoleType?: ConsoleType }) {
  return tenantDb().station.findMany({
    where: {
      isActive: true,
      ...(filter.branchId ? { branchId: filter.branchId } : {}),
      ...(filter.consoleType ? { consoleType: filter.consoleType } : {}),
      branch: { isActive: true },
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      branchId: true,
      name: true,
      code: true,
      consoleType: true,
      consoleGeneration: true,
      screenSizeInches: true,
      screenType: true,
      maxPlayers: true,
      controllerCount: true,
      features: true,
      images: true,
      videoUrl: true,
      description: true,
      specifications: true,
      basePricePerHour: true,
      status: true,
    },
  });
}

export async function listPublicGames(filter: { q?: string; genre?: string; featured?: boolean; console?: string }) {
  return tenantDb().game.findMany({
    where: {
      isActive: true,
      ...(filter.q ? { title: { contains: filter.q } } : {}),
      ...(filter.genre ? { genre: filter.genre as never } : {}),
      ...(filter.featured !== undefined ? { isFeatured: filter.featured } : {}),
      ...(filter.console ? { supportedConsoles: { array_contains: [filter.console] } } : {}),
    },
    orderBy: [{ isFeatured: 'desc' }, { sortOrder: 'asc' }, { title: 'asc' }],
    select: {
      id: true,
      title: true,
      slug: true,
      genre: true,
      supportedConsoles: true,
      coverImageUrl: true,
      videoUrl: true,
      description: true,
      minPlayers: true,
      maxPlayers: true,
      isMultiplayer: true,
      isFeatured: true,
    },
    take: 200,
  });
}

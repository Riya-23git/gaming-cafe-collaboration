import { Router } from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { requireTenant } from '../../tenancy/context.js';
import { platformDb, withPlatformAccess } from '../../tenancy/platform-db.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { getSiteBootstrap } from './service.js';

/**
 * Per-tenant SEO/PWA files. The customer website server proxies /sitemap.xml, /robots.txt and
 * /manifest.webmanifest here with the visitor's Host, so every cafe gets its own.
 */
export const seoRouter: Router = Router();

/** The cafe's canonical origin: its primary verified custom domain, else its platform subdomain. */
export async function primaryOrigin(): Promise<string> {
  const t = requireTenant();
  const custom = await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'origin' }, reason: 'canonical origin' }, () =>
    platformDb().tenantDomain.findFirst({ where: { tenantId: t.id, type: 'CUSTOM', status: 'VERIFIED', isPrimary: true }, select: { hostname: true } }),
  );
  return `https://${custom?.hostname ?? `${t.slug}.${env().PLATFORM_DOMAIN}`}`;
}

async function brand() {
  const row = await tenantDb().siteContent.findFirst({ where: { key: 'branding', locale: 'en', publishedAt: { not: null } }, select: { published: true } });
  const b = (row?.published ?? {}) as { primaryColor?: string; logoUrl?: string | null; faviconUrl?: string | null };
  return { color: /^#[0-9a-f]{6}$/i.test(b.primaryColor ?? '') ? b.primaryColor! : '#8B5CF6', icon: b.faviconUrl ?? b.logoUrl ?? null };
}

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

seoRouter.get('/sitemap.xml', async (req, res) => {
  const origin = (req.query.origin as string | undefined)?.match(/^https?:\/\/[a-z0-9.:-]+$/i)?.[0] ?? (await primaryOrigin());
  const db = tenantDb();
  const [stations, posts, tournaments, site] = await Promise.all([
    db.station.findMany({ where: { isActive: true, branch: { isActive: true } }, select: { id: true, updatedAt: true } }),
    db.blogPost.findMany({ where: { status: 'PUBLISHED', publishedAt: { lte: new Date() } }, select: { slug: true, updatedAt: true } }),
    db.tournament.findMany({ where: { status: { in: ['PUBLISHED', 'REGISTRATION_CLOSED', 'ONGOING', 'COMPLETED'] } }, select: { slug: true, updatedAt: true } }),
    getSiteBootstrap('en'),
  ]);
  // Only sections that actually have public content are listed (no empty or 404 pages).
  const s = site.sections;
  const offers = ((site.content.offers as { items?: unknown[] } | undefined)?.items?.length ?? 0) > 0 || s.memberships;
  const staticPaths = [
    '/', '/stations', '/pricing', '/contact', '/book',
    ...(s.games ? ['/games'] : []), ...(s.menu ? ['/menu'] : []), ...(offers ? ['/offers'] : []), ...(s.tournaments ? ['/tournaments'] : []),
    ...(s.events ? ['/events'] : []), ...(s.gallery ? ['/gallery'] : []), ...(s.blog ? ['/blog'] : []),
    ...(['privacy', 'terms', 'refund'] as const).filter((k) => site.content[`policies.${k}`]).map((k) => `/policies/${k}`),
  ];
  const urls = [
    ...staticPaths.map((p) => ({ loc: `${origin}${p}`, lastmod: null as Date | null })),
    ...stations.map((s) => ({ loc: `${origin}/stations/${s.id}`, lastmod: s.updatedAt })),
    ...posts.map((p) => ({ loc: `${origin}/blog/${p.slug}`, lastmod: p.updatedAt })),
    ...tournaments.map((t) => ({ loc: `${origin}/tournaments/${t.slug}`, lastmod: t.updatedAt })),
  ];
  res.type('application/xml').setHeader('Cache-Control', 'public, max-age=3600');
  res.send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${xml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.toISOString().slice(0, 10)}</lastmod>` : ''}</url>`)
      .join('\n')}\n</urlset>\n`,
  );
});

seoRouter.get('/robots.txt', async (req, res) => {
  const origin = (req.query.origin as string | undefined)?.match(/^https?:\/\/[a-z0-9.:-]+$/i)?.[0] ?? (await primaryOrigin());
  res.type('text/plain').setHeader('Cache-Control', 'public, max-age=3600');
  res.send(`User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /account\nDisallow: /login\nDisallow: /checkout\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`);
});

seoRouter.get('/manifest.webmanifest', async (_req, res) => {
  const t = requireTenant();
  res.type('application/manifest+json').setHeader('Cache-Control', 'public, max-age=3600');
  res.send(
    JSON.stringify({
      name: t.name,
      short_name: t.name.length > 12 ? t.name.slice(0, 12).trim() : t.name,
      start_url: '/?source=pwa',
      scope: '/',
      display: 'standalone',
      background_color: '#080B12',
      theme_color: '#080B12',
      lang: t.defaultLocale,
      icons: [192, 512].map((size) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any maskable' })),
      // Long-press the installed app icon: straight to the common tasks.
      shortcuts: [
        { name: 'Book a station', short_name: 'Book', url: '/book?source=pwa' },
        { name: 'My bookings', short_name: 'Bookings', url: '/account/bookings?source=pwa' },
        ...(t.plan?.features?.memberships ? [{ name: 'My membership', short_name: 'Membership', url: '/account/membership?source=pwa' }] : []),
        { name: 'Wallet', short_name: 'Wallet', url: '/account/wallet?source=pwa' },
      ].map((sc) => ({ ...sc, icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }] })),
    }),
  );
});

/** App icon: the tenant's uploaded icon if present is not re-fetched here; a branded monogram is rendered. */
seoRouter.get(/^\/icon-(192|512)\.png$/, async (req, res) => {
  const size = Number(z.string().parse((req.params as unknown as string[])[0]));
  const t = requireTenant();
  const b = await brand();
  const letter = (t.name.replace(/[^A-Za-z0-9]/g, '')[0] ?? 'G').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><rect width="100" height="100" fill="#080B12"/><circle cx="50" cy="50" r="34" fill="${b.color}"/><text x="50" y="62" font-family="Arial, sans-serif" font-size="36" font-weight="700" text-anchor="middle" fill="#F8FAFC">${letter}</text></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  res.type('image/png').setHeader('Cache-Control', 'public, max-age=86400');
  res.send(png);
});

/**
 * Default share image (1200×630) for pages without their own photo: the cafe's name, cities and brand
 * colour on the dark theme. Only real configured data is drawn; pages with a cover/hero photo use that instead.
 */
seoRouter.get('/og-image.png', async (_req, res) => {
  const t = requireTenant();
  const b = await brand();
  const cities = await tenantDb().branch.findMany({ where: { isActive: true }, select: { city: true }, orderBy: { createdAt: 'asc' } });
  const place = [...new Set(cities.map((c) => c.city))].slice(0, 3).join(' · ');
  const name = t.name.length > 34 ? `${t.name.slice(0, 33).trim()}…` : t.name;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs><radialGradient id="g" cx="0.85" cy="0.15" r="0.9"><stop offset="0" stop-color="${b.color}" stop-opacity="0.55"/><stop offset="1" stop-color="#080B12" stop-opacity="0"/></radialGradient></defs>
<rect width="1200" height="630" fill="#080B12"/><rect width="1200" height="630" fill="url(#g)"/>
<rect x="80" y="96" width="96" height="8" rx="4" fill="${b.color}"/>
<text x="80" y="300" font-family="Arial, sans-serif" font-size="${name.length > 22 ? 64 : 84}" font-weight="700" fill="#F8FAFC">${xml(name)}</text>
<text x="80" y="370" font-family="Arial, sans-serif" font-size="34" fill="#CBD5E1">Gaming cafe${place ? ` · ${xml(place)}` : ''}</text>
<text x="80" y="540" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="${b.color}">Book a station online</text>
</svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  res.type('image/png').setHeader('Cache-Control', 'public, max-age=86400');
  res.send(png);
});

import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import { cafeClock } from '../../server/clock.js';
import type { BlogSummary, Branch, EventPackage, GalleryItem, Game, LiveBoardData, MenuCategory, PricingData, ReviewsData, Station, Tournament } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;

export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, {
    stations: '/stations',
    games: '/games?featured=true',
    live: '/live',
    pricing: '/pricing',
    reviews: '/reviews',
    tournaments: '/tournaments',
    events: '/events',
    gallery: '/gallery',
    blog: '/blog',
    branches: '/branches',
    menu: '/menu',
  });
  return {
    ...d,
    ...cafeClock(d.site.tenant.timezone),
    stations: d.stations as Station[],
    games: d.games as Game[],
    live: d.live as LiveBoardData,
    pricing: d.pricing as PricingData,
    reviews: d.reviews as ReviewsData,
    tournaments: (d.tournaments as Tournament[]).filter((t) => t.status !== 'COMPLETED').slice(0, 2),
    events: (d.events as EventPackage[]).slice(0, 3),
    gallery: (d.gallery as GalleryItem[]).slice(0, 7),
    blog: (d.blog as { items: BlogSummary[] }).items.slice(0, 3),
    branches: d.branches as Branch[],
    menu: d.menu as MenuCategory[],
  };
}

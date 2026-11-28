import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { GalleryItem } from '../../src/lib/types.js';

const CATS = ['INTERIOR', 'STATIONS', 'TOURNAMENTS', 'EVENTS', 'CUSTOMERS'];
export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const c = pageContext.urlParsed.search.category;
  const category = c && CATS.includes(c) ? c : undefined;
  const d = await loadPage(pageContext, { gallery: '/gallery' });
  const all = d.gallery as GalleryItem[];
  return { ...d, category, items: category ? all.filter((g) => g.category === category) : all, categories: [...new Set(all.map((g) => g.category))] };
}

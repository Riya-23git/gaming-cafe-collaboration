import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { Branch, ReviewsData } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { branches: '/branches', reviews: '/reviews' });
  return { ...d, branches: d.branches as Branch[], reviews: d.reviews as ReviewsData };
}

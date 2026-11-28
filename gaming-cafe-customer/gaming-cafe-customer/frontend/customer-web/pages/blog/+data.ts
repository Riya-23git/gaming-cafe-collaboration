import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { BlogSummary } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const s = pageContext.urlParsed.search;
  const page = Math.max(1, Math.min(500, Number.parseInt(s.page ?? '1', 10) || 1));
  const category = s.category?.slice(0, 80);
  const p = new URLSearchParams({ page: String(page) });
  if (category) p.set('category', category);
  const d = await loadPage(pageContext, { blog: `/blog?${p}` });
  const blog = d.blog as { items: BlogSummary[]; categories: Array<{ name: string; count: number }> };
  return { ...d, page, category, posts: blog.items, categories: blog.categories, hasNext: blog.items.length === 12 };
}

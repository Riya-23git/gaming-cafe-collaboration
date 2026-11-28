import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../../server/load.js';
import type { BlogPost } from '../../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { post: `/blog/${encodeURIComponent(pageContext.routeParams.slug ?? '')}` });
  return { ...d, post: d.post as BlogPost };
}

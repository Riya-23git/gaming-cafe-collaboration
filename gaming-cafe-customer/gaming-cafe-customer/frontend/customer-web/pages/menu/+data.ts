import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { MenuCategory } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { menu: '/menu' });
  return { ...d, menu: d.menu as MenuCategory[] };
}

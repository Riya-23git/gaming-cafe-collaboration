import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { Tournament } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { tournaments: '/tournaments' });
  const all = d.tournaments as Tournament[];
  return { ...d, upcoming: all.filter((t) => t.status !== 'COMPLETED'), past: all.filter((t) => t.status === 'COMPLETED').reverse() };
}

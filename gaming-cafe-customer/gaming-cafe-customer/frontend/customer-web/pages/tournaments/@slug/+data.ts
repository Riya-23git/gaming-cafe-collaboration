import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../../server/load.js';
import type { Tournament } from '../../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { tournament: `/tournaments/${encodeURIComponent(pageContext.routeParams.slug ?? '')}` });
  return { ...d, tournament: d.tournament as Tournament };
}

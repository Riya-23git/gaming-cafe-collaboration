import type { PageContextServer } from 'vike/types';
import { cafeClock } from '../../../server/clock.js';
import { loadPage } from '../../../server/load.js';
import type { Branch, LiveBoardData, StationDetail } from '../../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const id = encodeURIComponent(pageContext.routeParams.id ?? '');
  const d = await loadPage(pageContext, { station: `/stations/${id}`, live: '/live', branches: '/branches' });
  return { ...d, ...cafeClock(d.site.tenant.timezone), station: d.station as StationDetail, live: d.live as LiveBoardData, branches: d.branches as Branch[] };
}

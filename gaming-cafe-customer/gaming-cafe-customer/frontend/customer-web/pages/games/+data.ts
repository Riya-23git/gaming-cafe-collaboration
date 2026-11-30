import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { Game, LiveBoardData, Station } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;

/** Same data as the home page's games section: featured games (all games when none are featured), stations, live board. */
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { featured: '/games?featured=true', all: '/games', stations: '/stations', live: '/live' });
  const featured = d.featured as Game[];
  return {
    ...d,
    games: featured.length ? featured : (d.all as Game[]),
    stations: d.stations as Station[],
    live: d.live as LiveBoardData,
  };
}

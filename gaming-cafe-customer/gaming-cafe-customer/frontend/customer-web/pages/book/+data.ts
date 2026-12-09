import type { PageContextServer } from 'vike/types';
import { ApiError, apiGet, visitorIp } from '../../server/api.js';
import { cafeClock } from '../../server/clock.js';
import { loadPage } from '../../server/load.js';
import type { AvailabilityResult, Branch, ConsoleType, Game, Station } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;

/** Booking search. Availability is read live from the API on every request (never cached). */
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { branches: '/branches', stations: '/stations', games: '/games' });
  const s = pageContext.urlParsed.search;
  const query = {
    date: s.date,
    startMinute: s.startMinute,
    durationMinutes: s.durationMinutes,
    // Bookings are for 1 to 4 players.
    players: String(Math.min(4, Math.max(1, Number(s.players) || 1))),
    ...(s.branchId ? { branchId: s.branchId } : {}),
    ...(s.consoleType ? { consoleType: s.consoleType } : {}),
  };
  let result: AvailabilityResult | null = null;
  let error: string | null = null;
  if (query.date && query.startMinute && query.durationMinutes) {
    try {
      result = await apiGet<AvailabilityResult>(`/api/v1/public/availability?${new URLSearchParams(query as Record<string, string>)}`, d.host, undefined, visitorIp(pageContext.headers));
    } catch (err) {
      error = err instanceof ApiError && err.status < 500 ? (err.status === 429 ? 'Too many searches. Please wait a minute and try again.' : err.message) : 'Availability could not be loaded. Please try again.';
    }
  }
  const stations = d.stations as Station[];
  const games = ((d.games ?? []) as Game[]).map((g) => g.title);
  // Each station is set up for one game and named after it, so a chosen game narrows the free stations to that one.
  const game = s.game && games.includes(s.game) ? s.game : null;
  // Hero clip for the chosen game: uploaded in the admin (game, else its station); null → the bundled theme clip.
  const same = (a: string) => game !== null && a.trim().toLowerCase() === game.toLowerCase();
  const gameClip = game ? (((d.games ?? []) as Game[]).find((g) => same(g.title))?.videoUrl ?? stations.find((x) => same(x.name))?.videoUrl ?? null) : null;
  if (result && game) result = { ...result, available: result.available.filter((x) => x.name.trim().toLowerCase() === game.toLowerCase()) };
  return {
    ...d,
    ...cafeClock(d.site.tenant.timezone),
    branches: d.branches as Branch[],
    consoles: [...new Set(stations.map((x) => x.consoleType))] as ConsoleType[],
    /** Setups for step 1: every active station created in the admin (Station setup). */
    stations,
    /** Preselected setup from a link (/book?setup=<id>). */
    setup: s.setup && stations.some((x) => x.id === s.setup) ? s.setup : null,
    games,
    game,
    gameClip,
    query: { ...query, startMinute: Number(query.startMinute ?? -1), durationMinutes: Number(query.durationMinutes ?? 0), players: Number(query.players) || 1 },
    result,
    error,
  };
}

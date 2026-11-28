import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { Game } from '../../src/lib/types.js';

const GENRES = ['ACTION', 'ADVENTURE', 'RACING', 'SPORTS', 'FIGHTING', 'MULTIPLAYER', 'SIMULATION', 'SHOOTING', 'OTHER'];
const CONSOLES = ['PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM'];
export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const s = pageContext.urlParsed.search;
  const q = (s.q ?? '').trim().slice(0, 80);
  const genre = s.genre && GENRES.includes(s.genre) ? s.genre : undefined;
  const console = s.console && CONSOLES.includes(s.console) ? s.console : undefined;
  const p = new URLSearchParams();
  if (q) p.set('q', q);
  if (genre) p.set('genre', genre);
  if (console) p.set('console', console);
  const d = await loadPage(pageContext, { games: `/games?${p}`, all: '/games' });
  const all = d.all as Game[];
  return {
    ...d,
    q,
    genre,
    console,
    games: d.games as Game[],
    genres: [...new Set(all.map((g) => g.genre))],
    consoles: [...new Set(all.flatMap((g) => g.supportedConsoles))],
  };
}

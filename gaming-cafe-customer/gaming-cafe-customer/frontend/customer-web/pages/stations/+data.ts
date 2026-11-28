import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { LiveBoardData, Station } from '../../src/lib/types.js';

const CONSOLES = ['PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM'];
export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const c = pageContext.urlParsed.search.console;
  const console = c && CONSOLES.includes(c) ? c : undefined;
  const d = await loadPage(pageContext, { all: '/stations', live: '/live' });
  const all = d.all as Station[];
  return { ...d, console, stations: console ? all.filter((s) => s.consoleType === console) : all, consoles: [...new Set(all.map((s) => s.consoleType))], live: d.live as LiveBoardData };
}

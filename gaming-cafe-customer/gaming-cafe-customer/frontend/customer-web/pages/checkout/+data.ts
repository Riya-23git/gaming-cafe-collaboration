import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { MenuCategory } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;

/** Checkout shell: the price itself is always fetched from the API for the signed-in customer. */
export async function data(pageContext: PageContextServer) {
  const s = pageContext.urlParsed.search;
  const d = await loadPage(pageContext, { menu: '/menu' });
  return {
    ...d,
    menu: (d.menu as MenuCategory[]).map((c) => ({ ...c, menuItems: c.menuItems.filter((i) => i.isAvailable) })).filter((c) => c.menuItems.length),
    slot: {
      stationId: s.stationId ?? '',
      date: s.date ?? '',
      startMinute: Number(s.startMinute ?? -1),
      durationMinutes: Number(s.durationMinutes ?? 0),
      players: Math.max(1, Number(s.players ?? 1) || 1),
    },
    /** More sessions on the same setup and day (?slots=870-60,1080-120 → start-duration in minutes). */
    extra: String(s.slots ?? '')
      .split(',')
      .map((p) => p.split('-').map(Number))
      .filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a! >= 0 && a! < 1440 && b! >= 15 && b! <= 1440)
      .slice(0, 5)
      .map(([a, b]) => ({ startMinute: a!, durationMinutes: b! })),
  };
}

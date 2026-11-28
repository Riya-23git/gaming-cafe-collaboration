import type { PageContextServer } from 'vike/types';
import { cafeClock } from '../../server/clock.js';
import { loadPage } from '../../server/load.js';
import type { Branch, EventPackage } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { events: '/events', branches: '/branches' });
  const events = d.events as EventPackage[];
  const pkg = pageContext.urlParsed.search.package;
  return { ...d, ...cafeClock(d.site.tenant.timezone), events, branches: d.branches as Branch[], preselect: events.some((e) => e.id === pkg) ? pkg : undefined };
}

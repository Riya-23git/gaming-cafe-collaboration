import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../server/load.js';
import type { MembershipPlan } from '../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const d = await loadPage(pageContext, { memberships: '/memberships' });
  return { ...d, memberships: d.memberships as MembershipPlan[] };
}

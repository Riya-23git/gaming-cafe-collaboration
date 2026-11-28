import { render } from 'vike/abort';
import type { PageContextServer } from 'vike/types';
import { loadPage } from '../../../server/load.js';
import type { PolicyContent } from '../../../src/lib/types.js';

export type Data = Awaited<ReturnType<typeof data>>;
export async function data(pageContext: PageContextServer) {
  const key = pageContext.routeParams.key ?? '';
  if (!['privacy', 'terms', 'refund'].includes(key)) throw render(404, 'That page could not be found.');
  const d = await loadPage(pageContext, {});
  const policy = d.site.content[`policies.${key}`] as PolicyContent | undefined;
  if (!policy) throw render(404, 'This policy has not been published yet.');
  return { ...d, key, policy };
}

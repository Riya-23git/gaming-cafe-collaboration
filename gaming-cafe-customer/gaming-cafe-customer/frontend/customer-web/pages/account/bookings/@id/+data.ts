import type { PageContextServer } from 'vike/types';
import { loadSite } from '../../../../server/site.js';

export type Data = Awaited<ReturnType<typeof data>>;
export const data = (pageContext: PageContextServer) => loadSite(pageContext);

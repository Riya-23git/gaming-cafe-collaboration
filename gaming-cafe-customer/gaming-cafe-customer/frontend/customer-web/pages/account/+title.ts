import type { PageContext } from 'vike/types';
import type { Data } from './+data.js';

export const title = (pageContext: PageContext<Data>) => `My account — ${pageContext.data.site.tenant.name}`;

import type { PageContext } from 'vike/types';
import type { Data } from './+data.js';

export const title = (pageContext: PageContext<Data>) => `Sign in — ${pageContext.data.site.tenant.name}`;

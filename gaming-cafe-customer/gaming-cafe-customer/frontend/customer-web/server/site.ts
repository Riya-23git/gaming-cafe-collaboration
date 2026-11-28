import type { PageContextServer } from 'vike/types';
import { loadPage } from './load.js';

/** Tenant bootstrap only (branding, name, branches, published content). */
export const loadSite = (pageContext: PageContextServer) => loadPage(pageContext, {});

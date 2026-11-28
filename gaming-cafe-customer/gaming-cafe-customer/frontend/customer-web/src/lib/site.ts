import { useData } from 'vike-react/useData';
import type { PublicSiteBootstrap } from '@gcs/types';
import type { ContactContent, SeoContent } from './types.js';

export interface BaseData {
  site: PublicSiteBootstrap;
  origin: string;
  locale: 'en' | 'ta';
  path: string;
}

/** Common page data every page loader returns (see server/load.ts). */
export const useSite = () => useData<BaseData>();

export function contactOf(site: PublicSiteBootstrap) {
  const c = (site.content.contact ?? {}) as ContactContent;
  const b = site.branches[0];
  return { phone: c.phone || b?.phone || null, whatsapp: c.whatsapp || b?.whatsapp || c.phone || b?.phone || null, email: c.email || null, note: c.note || null };
}
export const seoOf = (site: PublicSiteBootstrap) => (site.content.seo ?? null) as SeoContent | null;

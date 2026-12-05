import { render } from 'vike/abort';
import type { PageContextServer } from 'vike/types';
import type { PublicSiteBootstrap } from '@gcs/types';
import { ApiError, apiGet, DEMO, visitorIp } from './api.js';

export type Locale = 'en' | 'ta';

function cookie(header: string | undefined, name: string): string | undefined {
  return header?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
}

/** Public origin of this request (for canonical URLs, sitemap and Open Graph). nginx sets X-Forwarded-Proto. */
export function originOf(pageContext: PageContextServer): string {
  const host = pageContext.headers?.host ?? 'localhost';
  const proto = pageContext.headers?.['x-forwarded-proto']?.split(',')[0]?.trim() || (/^(localhost|127\.|[\w-]+\.localhost)(:\d+)?$/.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

function mapError(err: unknown): never {
  if (err instanceof ApiError) {
    if (err.code === 'TENANT_NOT_FOUND') throw render(404, 'This gaming cafe could not be found.');
    if (err.code === 'TENANT_SUSPENDED' || err.code === 'TENANT_INACTIVE') throw render(503, 'This gaming cafe is temporarily unavailable.');
    if (err.status === 404 || (err.status === 422 && err.code === 'VALIDATION_FAILED')) throw render(404, 'That page could not be found.');
    // The visitor's IP is over the API's public rate limit: say so (429), not a generic server error.
    if (err.status === 429) throw render(429, 'Too many requests right now. Please wait a moment and try again.');
  }
  throw err;
}

/**
 * Loads the tenant bootstrap plus any page-specific public API resources in parallel. The visitor's
 * Host header is forwarded so the API resolves the same tenant (tenant_id is never taken from input).
 */
export async function loadPage<R extends Record<string, string>>(
  pageContext: PageContextServer,
  resources: R,
): Promise<{ site: PublicSiteBootstrap; host: string; origin: string; locale: Locale; path: string } & { [K in keyof R]: unknown }> {
  // Pre-rendering the demo build has no visitor request (no Host header): use a placeholder host.
  const host = pageContext.headers?.host ?? (DEMO ? 'demo.local' : undefined);
  if (!host) throw render(404, 'This gaming cafe could not be found.');
  const q = pageContext.urlParsed.search.lang;
  const locale: Locale = q === 'ta' || q === 'en' ? q : cookie(pageContext.headers?.cookie, 'gcs_lang') === 'ta' ? 'ta' : 'en';
  const keys = Object.keys(resources) as Array<keyof R>;
  const ip = visitorIp(pageContext.headers);
  try {
    const [site, ...rest] = await Promise.all([
      apiGet<PublicSiteBootstrap>(`/api/v1/public/bootstrap?locale=${locale}`, host, undefined, ip),
      ...keys.map((k) => apiGet<unknown>(`/api/v1/public${resources[k]}`, host, undefined, ip)),
    ]);
    const extra = Object.fromEntries(keys.map((k, i) => [k, rest[i]])) as { [K in keyof R]: unknown };
    // A language the cafe has switched off (Cafe settings → Website languages) falls back to its default, even if the
    // visitor picked it earlier (?lang= or the gcs_lang cookie). The API already serves default-language content then.
    const supported = (site.tenant.supportedLocales ?? []) as string[];
    const shown: Locale = supported.includes(locale) ? locale : (site.tenant.defaultLocale === 'ta' ? 'ta' : 'en');
    return { site, host, origin: originOf(pageContext), locale: shown, path: pageContext.urlParsed.pathname, ...extra };
  } catch (err) {
    mapError(err);
  }
}

/** Same as loadPage but an optional resource that fails (e.g. a plan feature is off) resolves to a fallback. */
export async function optional<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

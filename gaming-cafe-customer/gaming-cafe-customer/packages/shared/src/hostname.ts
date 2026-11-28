/**
 * Hostname parsing for tenant resolution. Pure function — DB lookups happen in the API.
 */
export const RESERVED_SUBDOMAINS = new Set([
  'www', 'api', 'admin', 'platform', 'app', 'static', 'cdn', 'assets', 'mail', 'status', 'docs', 'help', 'support', 'billing',
]);

const HOST_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export type HostClassification =
  | { kind: 'platform_root' }
  | { kind: 'platform_admin' }
  | { kind: 'tenant_subdomain'; slug: string }
  | { kind: 'custom_domain'; hostname: string }
  | { kind: 'invalid'; reason: string };

/** Lower-cases, strips port and trailing dot. Returns null for anything that is not a valid hostname. */
export function normalizeHost(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let host = raw.trim().toLowerCase();
  if (host.startsWith('[')) return null; // IPv6 literals are never tenant hosts
  const colon = host.lastIndexOf(':');
  if (colon !== -1) {
    const port = host.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) return null;
    host = host.slice(0, colon);
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!HOST_RE.test(host)) return null;
  return host;
}

export function classifyHost(rawHost: string | undefined | null, platformDomain: string): HostClassification {
  const host = normalizeHost(rawHost);
  if (!host) return { kind: 'invalid', reason: 'Malformed host header' };
  const root = platformDomain.toLowerCase();
  if (host === root || host === `www.${root}`) return { kind: 'platform_root' };
  if (host === `platform.${root}`) return { kind: 'platform_admin' };
  if (host.endsWith(`.${root}`)) {
    const label = host.slice(0, -(root.length + 1));
    if (label.includes('.')) return { kind: 'invalid', reason: 'Nested subdomains are not tenant hosts' };
    if (RESERVED_SUBDOMAINS.has(label)) return { kind: 'invalid', reason: 'Reserved subdomain' };
    if (!SLUG_RE.test(label)) return { kind: 'invalid', reason: 'Invalid tenant slug' };
    return { kind: 'tenant_subdomain', slug: label };
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return { kind: 'invalid', reason: 'IP addresses are not tenant hosts' };
  return { kind: 'custom_domain', hostname: host };
}

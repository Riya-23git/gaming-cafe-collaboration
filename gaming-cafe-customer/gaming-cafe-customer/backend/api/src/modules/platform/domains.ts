import { promises as dnsp } from 'node:dns';
import { connect as tlsConnect } from 'node:tls';
import { Router } from 'express';
import { classifyHost } from '@gcs/shared';
import { domainAddSchema } from '@gcs/validation';
import { env } from '../../config/env.js';
import { randomToken } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { requireFeature } from '../../tenancy/plan.js';
import { platformDb, withPlatformAccess } from '../../tenancy/platform-db.js';
import { invalidateTenantCache } from '../../tenancy/resolver.js';
import { audit, platformAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/middleware.js';

/**
 * Custom domains (spec §10). A cafe proves ownership with a DNS TXT record
 *   _gcs-verify.<hostname>  TXT  "gcs-verify=<token>"
 * and routes traffic with a CNAME to the edge (or A records for an apex). Only VERIFIED domains resolve to the cafe
 * (resolver.ts). Certificates are issued on demand by the TLS edge, which first asks /api/internal/tls-ask whether the
 * hostname belongs to a live cafe — so nobody can make the platform request certificates for arbitrary names.
 */

const SYSTEM = { actor: { type: 'SYSTEM' as const, job: 'domains' }, reason: 'custom domain management' };
const MAX_CUSTOM_DOMAINS = 3;
const SSL_EXPIRY_WARN_DAYS = 14;

export interface DnsLookup {
  txt(name: string): Promise<string[]>;
  cname(name: string): Promise<string[]>;
  a(name: string): Promise<string[]>;
}
const systemDns: DnsLookup = {
  txt: async (n) => (await dnsp.resolveTxt(n)).map((parts) => parts.join('')),
  cname: (n) => dnsp.resolveCname(n),
  a: (n) => dnsp.resolve4(n),
};
let dns: DnsLookup = systemDns;
/** Tests replace DNS (the sandbox has no resolver for real domains). */
export function setDnsLookup(d: DnsLookup | null): void {
  dns = d ?? systemDns;
}
const safe = async (p: Promise<string[]>) => p.catch(() => [] as string[]);

export type CertProbe = (hostname: string) => Promise<{ validTo: Date } | null>;
const systemProbe: CertProbe = (hostname) =>
  new Promise((resolve) => {
    const socket = tlsConnect({ host: hostname, port: 443, servername: hostname, timeout: 8000 }, () => {
      const cert = socket.getPeerCertificate();
      const ok = socket.authorized && cert?.valid_to;
      socket.end();
      resolve(ok ? { validTo: new Date(cert.valid_to) } : null);
    });
    socket.on('error', () => resolve(null));
    socket.on('timeout', () => {
      socket.destroy();
      resolve(null);
    });
  });
let probe: CertProbe = systemProbe;
export function setCertProbe(p: CertProbe | null): void {
  probe = p ?? systemProbe;
}

export const verificationName = (hostname: string) => `_gcs-verify.${hostname}`;
export const verificationValue = (token: string) => `gcs-verify=${token}`;
function routingTarget(slug: string) {
  return env().CUSTOM_DOMAIN_TARGET ?? `${slug}.${env().PLATFORM_DOMAIN}`;
}
const edgeIps = () =>
  env()
    .CUSTOM_DOMAIN_IPS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

async function checkDns(hostname: string, token: string, slug: string) {
  const [txt, cname, a] = await Promise.all([safe(dns.txt(verificationName(hostname))), safe(dns.cname(hostname)), safe(dns.a(hostname))]);
  const target = routingTarget(slug);
  const ownership = txt.some((t) => t.trim() === verificationValue(token));
  const viaCname = cname.some((c) => c.toLowerCase().replace(/\.$/, '') === target);
  const ips = edgeIps();
  const viaA = ips.length > 0 && a.length > 0 && a.every((ip) => ips.includes(ip));
  return { ownership, routing: viaCname || viaA, found: { txt, cname, a } };
}

function present(d: { id: string; hostname: string; type: string; status: string; isPrimary: boolean; verificationToken: string; verifiedAt: Date | null; sslStatus: string; sslExpiresAt: Date | null; lastCheckedAt: Date | null }, slug: string) {
  return {
    id: d.id,
    hostname: d.hostname,
    type: d.type,
    status: d.status,
    isPrimary: d.isPrimary,
    verifiedAt: d.verifiedAt,
    sslStatus: d.sslStatus,
    sslExpiresAt: d.sslExpiresAt,
    lastCheckedAt: d.lastCheckedAt,
    dns:
      d.type === 'CUSTOM'
        ? {
            txt: { name: verificationName(d.hostname), value: verificationValue(d.verificationToken) },
            cname: { name: d.hostname, value: routingTarget(slug) },
            a: edgeIps(),
          }
        : null,
  };
}

/* ------------------------------------------------------------------ cafe admin -------------------------------------- */

export const domainsRouter: Router = Router();
const guard = [requireFeature('customDomain'), requirePermission('settings:manage')];

domainsRouter.get('/domains', requirePermission('settings:manage'), async (_req, res) => {
  const t = requireTenant();
  const rows = await withPlatformAccess(SYSTEM, () => platformDb().tenantDomain.findMany({ where: { tenantId: t.id }, orderBy: [{ type: 'desc' }, { createdAt: 'asc' }] }));
  sendOk(res, { domains: rows.map((d) => present(d, t.slug)), available: Boolean(t.plan?.features?.customDomain), maxCustom: MAX_CUSTOM_DOMAINS });
});

domainsRouter.post('/domains', ...guard, async (req, res) => {
  const { hostname } = domainAddSchema.parse(req.body);
  const t = requireTenant();
  const root = env().PLATFORM_DOMAIN;
  if (hostname === root || hostname.endsWith(`.${root}`)) throw new AppError('VALIDATION_FAILED', 'Use your own domain, not the platform’s', [{ path: 'hostname', message: 'Not allowed' }]);
  if (classifyHost(hostname, root).kind !== 'custom_domain') throw new AppError('VALIDATION_FAILED', 'This domain cannot be used', [{ path: 'hostname', message: 'Not allowed' }]);
  const row = await withPlatformAccess(SYSTEM, async () => {
    const db = platformDb();
    if ((await db.tenantDomain.count({ where: { tenantId: t.id, type: 'CUSTOM' } })) >= MAX_CUSTOM_DOMAINS) throw new AppError('PLAN_LIMIT_REACHED', `At most ${MAX_CUSTOM_DOMAINS} custom domains`);
    if (await db.tenantDomain.findUnique({ where: { hostname }, select: { id: true } })) throw new AppError('CONFLICT', 'This domain is already connected to a cafe', [{ path: 'hostname', message: 'Taken' }]);
    return db.tenantDomain.create({ data: { tenantId: t.id, hostname, type: 'CUSTOM', status: 'PENDING_VERIFICATION', verificationToken: randomToken(18) } });
  });
  await audit({ action: 'domain.added', entityType: 'tenant_domain', entityId: row.id, after: { hostname } });
  sendOk(res, present(row, t.slug), undefined, 201);
});

async function ownDomain(id: string) {
  const tenantId = requireTenantId();
  const d = await withPlatformAccess(SYSTEM, () => platformDb().tenantDomain.findFirst({ where: { id, tenantId } }));
  if (!d) throw new AppError('NOT_FOUND', 'Domain not found');
  return d;
}
const idOf = (req: { params: unknown }) => String((req.params as { id?: string }).id ?? '');

domainsRouter.post('/domains/:id/verify', ...guard, async (req, res) => {
  const t = requireTenant();
  const d = await ownDomain(idOf(req));
  if (d.type !== 'CUSTOM') throw new AppError('BAD_REQUEST', 'Your platform address is always verified');
  const check = await checkDns(d.hostname, d.verificationToken, t.slug);
  const now = new Date();
  const status = check.ownership ? 'VERIFIED' : d.status === 'VERIFIED' ? 'VERIFIED' : 'FAILED';
  const updated = await withPlatformAccess(SYSTEM, () =>
    platformDb().tenantDomain.update({ where: { id: d.id }, data: { status, lastCheckedAt: now, ...(check.ownership && d.status !== 'VERIFIED' ? { verifiedAt: now, sslStatus: 'PENDING' } : {}) } }),
  );
  if (updated.status !== d.status) {
    await invalidateTenantCache(t.id, [d.hostname]);
    await audit({ action: 'domain.verification', entityType: 'tenant_domain', entityId: d.id, before: { status: d.status }, after: { status: updated.status, routing: check.routing } });
  }
  sendOk(res, { ...present(updated, t.slug), check: { ownership: check.ownership, routing: check.routing, found: check.found } });
});

domainsRouter.post('/domains/:id/primary', ...guard, async (req, res) => {
  const t = requireTenant();
  const d = await ownDomain(idOf(req));
  if (d.status !== 'VERIFIED') throw new AppError('CONFLICT', 'Verify the domain first');
  await withPlatformAccess(SYSTEM, () =>
    platformDb().$transaction([platformDb().tenantDomain.updateMany({ where: { tenantId: t.id, isPrimary: true }, data: { isPrimary: false } }), platformDb().tenantDomain.update({ where: { id: d.id }, data: { isPrimary: true } })]),
  );
  await invalidateTenantCache(t.id);
  await audit({ action: 'domain.primary', entityType: 'tenant_domain', entityId: d.id, after: { hostname: d.hostname } });
  sendOk(res, { primary: d.hostname });
});

domainsRouter.delete('/domains/:id', requirePermission('settings:manage'), async (req, res) => {
  const t = requireTenant();
  const d = await ownDomain(idOf(req));
  if (d.type !== 'CUSTOM') throw new AppError('BAD_REQUEST', 'Your platform address cannot be removed');
  await withPlatformAccess(SYSTEM, async () => {
    await platformDb().tenantDomain.delete({ where: { id: d.id } });
    // Removing the primary hands it back to the platform subdomain.
    if (d.isPrimary) await platformDb().tenantDomain.updateMany({ where: { tenantId: t.id, type: 'SUBDOMAIN' }, data: { isPrimary: true } });
  });
  await invalidateTenantCache(t.id, [d.hostname]);
  await audit({ action: 'domain.removed', entityType: 'tenant_domain', entityId: d.id, before: { hostname: d.hostname } });
  sendOk(res, { removed: true });
});

/* ------------------------------------------------------------------ TLS edge ---------------------------------------- */

const isLoopback = (ip: string | undefined) => Boolean(ip && (ip === '::1' || ip.startsWith('127.') || ip === '::ffff:127.0.0.1'));

/**
 * GET /api/internal/tls-ask?domain=<host> — Caddy `on_demand_tls { ask … }`. 200 only for a VERIFIED custom domain of a
 * cafe that is live (or billing-locked, so the owner can reach the pay screen); 404 otherwise.
 */
export const tlsAskRouter: Router = Router();
tlsAskRouter.get('/', async (req, res) => {
  const token = env().TLS_ASK_TOKEN;
  // Proxied requests (X-Forwarded-For set) never count as local: the edge calls the API directly.
  const local = isLoopback(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];
  if (!local && !(token && req.query.token === token)) {
    res.status(403).end();
    return;
  }
  const host = String(req.query.domain ?? '').toLowerCase();
  const ok = await withPlatformAccess(SYSTEM, async () => {
    const d = await platformDb().tenantDomain.findUnique({ where: { hostname: host }, select: { status: true, type: true, tenant: { select: { status: true } } } });
    return Boolean(d && d.type === 'CUSTOM' && d.status === 'VERIFIED' && ['ACTIVE', 'TRIAL', 'SUSPENDED'].includes(d.tenant.status));
  });
  res.status(ok ? 200 : 404).end();
});

/* ------------------------------------------------------------------ worker: re-check -------------------------------- */

/**
 * Periodic check of verified custom domains: the TXT record must still be there (a domain sold or re-pointed stops
 * resolving to the cafe), and the served certificate's expiry is recorded (ACTIVE / EXPIRING / FAILED).
 */
export async function recheckDomains(now = new Date(), limit = 200): Promise<{ checked: number; disabled: number; expiring: number }> {
  const rows = await withPlatformAccess(SYSTEM, () =>
    platformDb().tenantDomain.findMany({
      where: { type: 'CUSTOM', status: 'VERIFIED', OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(now.getTime() - 6 * 3_600_000) } }] },
      include: { tenant: { select: { slug: true } } },
      orderBy: { lastCheckedAt: 'asc' },
      take: limit,
    }),
  );
  let disabled = 0;
  let expiring = 0;
  for (const d of rows) {
    try {
      const check = await checkDns(d.hostname, d.verificationToken, d.tenant.slug);
      const cert = check.routing ? await probe(d.hostname) : null;
      const sslStatus = cert ? (cert.validTo.getTime() - now.getTime() < SSL_EXPIRY_WARN_DAYS * 86_400_000 ? 'EXPIRING' : 'ACTIVE') : d.sslStatus === 'PENDING' ? 'PENDING' : 'FAILED';
      if (sslStatus === 'EXPIRING') expiring += 1;
      await withPlatformAccess(SYSTEM, async () => {
        await platformDb().tenantDomain.update({
          where: { id: d.id },
          data: { lastCheckedAt: now, sslStatus, ...(cert ? { sslExpiresAt: cert.validTo } : {}), ...(check.ownership ? {} : { status: 'FAILED', isPrimary: false }) },
        });
        if (!check.ownership) {
          if (d.isPrimary) await platformDb().tenantDomain.updateMany({ where: { tenantId: d.tenantId, type: 'SUBDOMAIN' }, data: { isPrimary: true } });
          await platformAudit({ action: 'domain.verification_lost', targetTenantId: d.tenantId, targetType: 'tenant_domain', targetId: d.id, metadata: { hostname: d.hostname }, adminId: null });
        }
      });
      if (!check.ownership) {
        disabled += 1;
        await invalidateTenantCache(d.tenantId, [d.hostname]);
      }
    } catch (err) {
      logger.warn({ err, domainId: d.id }, 'domain re-check failed');
    }
  }
  return { checked: rows.length, disabled, expiring };
}

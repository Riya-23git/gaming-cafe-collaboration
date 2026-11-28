import { createHash } from 'node:crypto';
import { Router } from 'express';
import { impersonateSchema } from '@gcs/validation';
import { env } from '../../config/env.js';
import { randomToken } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { redis } from '../../lib/redis.js';
import { sendOk } from '../../http/response.js';
import { requireContext } from '../../tenancy/context.js';
import { platformKey } from '../../tenancy/keys.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { platformAudit } from '../audit/audit.js';
import { requirePlatformAdmin } from './auth.js';

/**
 * Support access ("impersonation", spec §9). A platform admin with tenants:impersonate gives a reason and receives a
 * single-use ticket (60 s, stored hashed in Redis). The cafe's admin app exchanges it on the cafe's own host for a
 * staff session as the owner that lasts at most IMPERSONATION_MINUTES and cannot be extended by refresh. Every action
 * in that session is written to the cafe's audit log with impersonator_id; the start is also in the platform log, and
 * the admin app shows a permanent banner. Billing actions are withheld from support sessions.
 */
export const IMPERSONATION_MINUTES = 60;
const TICKET_TTL_SECONDS = 60;

interface Ticket {
  tenantId: string;
  staffId: string;
  adminId: string;
  reason: string;
  lifetimeMs: number;
}
const keyOf = (ticket: string) => platformKey('imp-ticket', createHash('sha256').update(ticket).digest('hex'));

export async function consumeImpersonationTicket(ticket: string): Promise<Ticket | null> {
  const raw = await redis().getdel(keyOf(ticket));
  return raw ? (JSON.parse(raw) as Ticket) : null;
}

export const platformImpersonationRouter: Router = Router();

platformImpersonationRouter.post('/tenants/:id/impersonate', requirePlatformAdmin('tenants:impersonate'), async (req, res) => {
  const { reason } = impersonateSchema.parse(req.body);
  const id = String((req.params as { id?: string }).id ?? '');
  const p = requireContext().principal;
  if (p.kind !== 'platform_admin') throw new AppError('FORBIDDEN', 'Platform admin required');
  const tenant = await platformDb().tenant.findUnique({ where: { id }, select: { id: true, slug: true, status: true } });
  if (!tenant) throw new AppError('NOT_FOUND', 'Cafe not found');
  if (tenant.status === 'PENDING' || tenant.status === 'CANCELLED') throw new AppError('CONFLICT', 'This cafe is not live');
  const owner = await platformDb().staff.findFirst({ where: { tenantId: id, role: 'OWNER', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!owner) throw new AppError('CONFLICT', 'This cafe has no active owner account');
  const ticket = randomToken(32);
  const data: Ticket = { tenantId: id, staffId: owner.id, adminId: p.adminId, reason, lifetimeMs: IMPERSONATION_MINUTES * 60_000 };
  await redis().set(keyOf(ticket), JSON.stringify(data), 'EX', TICKET_TTL_SECONDS);
  await platformAudit({ action: 'tenant.impersonation_started', targetTenantId: id, targetType: 'tenant', targetId: id, impersonation: true, metadata: { reason, minutes: IMPERSONATION_MINUTES } });
  sendOk(res, { ticket, host: `${tenant.slug}.${env().PLATFORM_DOMAIN}`, path: '/admin/support-access', expiresInSeconds: TICKET_TTL_SECONDS, sessionMinutes: IMPERSONATION_MINUTES });
});

/** Live support sessions across all cafes, and ending one early. */
platformImpersonationRouter.get('/impersonations', requirePlatformAdmin('tenants:impersonate'), async (_req, res) => {
  const rows = await platformDb().userSession.findMany({
    where: { impersonatedByAdminId: { not: null }, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, tenantId: true, impersonatedByAdminId: true, impersonationReason: true, createdAt: true, expiresAt: true, tenant: { select: { name: true, slug: true } } },
  });
  const admins = await platformDb().platformAdmin.findMany({ where: { id: { in: rows.map((r) => r.impersonatedByAdminId!) } }, select: { id: true, name: true } });
  sendOk(res, rows.map((r) => ({ id: r.id, tenant: r.tenant, admin: admins.find((a) => a.id === r.impersonatedByAdminId)?.name ?? null, reason: r.impersonationReason, startedAt: r.createdAt, expiresAt: r.expiresAt })));
});

platformImpersonationRouter.post('/impersonations/:id/end', requirePlatformAdmin('tenants:impersonate'), async (req, res) => {
  const id = String((req.params as { id?: string }).id ?? '');
  const s = await platformDb().userSession.findFirst({ where: { id, impersonatedByAdminId: { not: null } }, select: { id: true, tenantId: true } });
  if (!s) throw new AppError('NOT_FOUND', 'Session not found');
  await platformDb().userSession.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'impersonation_ended' } });
  await platformDb().refreshToken.updateMany({ where: { sessionId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  await platformAudit({ action: 'tenant.impersonation_ended', targetTenantId: s.tenantId, targetType: 'user_session', targetId: id, impersonation: true });
  sendOk(res, { ended: true });
});

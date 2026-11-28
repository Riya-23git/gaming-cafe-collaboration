import type { ActorType } from '@gcs/types';
import { currentContext, requireContext, requireTenantId } from '../../tenancy/context.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { tenantDb } from '../../tenancy/tenant-db.js';

/** Removes secret-looking fields before an object is written to an audit log. */
export function redactForAudit(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactForAudit);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, /secret|token|password|otp|code_?hash|enc$/i.test(k) ? '[REDACTED]' : redactForAudit(v)]),
    );
  }
  return value;
}

function actor(): { actorType: ActorType; actorId: string | null } {
  const p = currentContext()?.principal;
  switch (p?.kind) {
    case 'customer':
      return { actorType: 'CUSTOMER', actorId: p.userId };
    case 'staff':
      return { actorType: 'STAFF', actorId: p.staffId };
    case 'platform_admin':
      return { actorType: 'PLATFORM_ADMIN', actorId: p.adminId };
    default:
      return { actorType: 'SYSTEM', actorId: null };
  }
}

/** Tenant audit trail (inside tenant context). */
export async function audit(entry: { action: string; entityType: string; entityId?: string | null; before?: unknown; after?: unknown }): Promise<void> {
  const ctx = requireContext();
  await tenantDb().auditLog.create({
    data: {
      tenantId: requireTenantId(),
      ...actor(),
      impersonatorId: ctx.principal.kind === 'staff' ? (ctx.principal.impersonatorId ?? null) : null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      before: entry.before === undefined ? undefined : (redactForAudit(entry.before) as object),
      after: entry.after === undefined ? undefined : (redactForAudit(entry.after) as object),
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      requestId: ctx.requestId,
    },
  });
}

/** Platform audit trail (inside a platform access grant). */
export async function platformAudit(entry: { action: string; targetTenantId?: string | null; targetType?: string; targetId?: string | null; metadata?: unknown; impersonation?: boolean; adminId?: string | null }): Promise<void> {
  const ctx = requireContext();
  const p = ctx.principal;
  await platformDb().platformAuditLog.create({
    data: {
      adminId: entry.adminId !== undefined ? entry.adminId : p.kind === 'platform_admin' ? p.adminId : null,
      action: entry.action,
      targetTenantId: entry.targetTenantId ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      impersonation: entry.impersonation ?? false,
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      requestId: ctx.requestId,
      metadata: entry.metadata === undefined ? undefined : (redactForAudit(entry.metadata) as object),
    },
  });
}

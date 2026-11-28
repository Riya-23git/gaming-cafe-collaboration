import { Router } from 'express';
import { z } from 'zod';
import { sendOk } from '../../http/response.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { requirePlatformAdmin } from './auth.js';

export const platformAuditRouter: Router = Router();

const q = z.object({ tenantId: z.string().max(30).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) });

platformAuditRouter.get('/', requirePlatformAdmin('audit:read'), async (req, res) => {
  const { tenantId, page, pageSize } = q.parse(req.query);
  const where = tenantId ? { targetTenantId: tenantId } : {};
  const [rows, total] = await Promise.all([
    platformDb().platformAuditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { admin: { select: { email: true } } } }),
    platformDb().platformAuditLog.count({ where }),
  ]);
  sendOk(
    res,
    rows.map((r) => ({ id: r.id.toString(), action: r.action, by: r.admin?.email ?? 'system', targetTenantId: r.targetTenantId, targetType: r.targetType, targetId: r.targetId, ip: r.ip, at: r.createdAt.toISOString(), metadata: r.metadata })),
    { page, pageSize, total },
  );
});

import { Router } from 'express';
import { z } from 'zod';
import { stockAdjustmentSchema } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireContext, requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { idParam, plain } from './crud.js';

/**
 * Inventory is an append-only ledger (inventory_logs). Stock changes are applied with a conditional
 * atomic update, so concurrent adjustments can never drive stock below zero or lose an update.
 */
export const inventoryRouter: Router = Router();

inventoryRouter.get('/inventory', requirePermission('inventory:manage'), async (_req, res) => {
  const items = await tenantDb().menuItem.findMany({
    where: { trackInventory: true, isActive: true },
    orderBy: [{ name: 'asc' }],
    include: { category: { select: { name: true } } },
  });
  sendOk(
    res,
    items.map((i) => ({ ...(plain(i) as object), low: i.stockQuantity <= i.lowStockThreshold })),
  );
});

inventoryRouter.get('/inventory/:id/movements', requirePermission('inventory:manage'), async (req, res) => {
  const id = idParam(req);
  if (!(await tenantDb().menuItem.findFirst({ where: { id }, select: { id: true } }))) throw new AppError('NOT_FOUND', 'Item not found');
  const rows = await tenantDb().inventoryLog.findMany({ where: { menuItemId: id }, orderBy: { createdAt: 'desc' }, take: 200 });
  sendOk(res, plain(rows));
});

inventoryRouter.post('/inventory/:id/adjust', requirePermission('inventory:manage'), async (req, res) => {
  const id = idParam(req);
  const body = stockAdjustmentSchema.parse(req.body);
  const db = tenantDb();
  const tenantId = requireTenantId();
  const item = await db.menuItem.findFirst({ where: { id } });
  if (!item) throw new AppError('NOT_FOUND', 'Item not found');
  if (!item.trackInventory) throw new AppError('BAD_REQUEST', 'Turn on stock tracking for this item first');

  const result = await db.$transaction(async (tx) => {
    const applied = await tx.menuItem.updateMany({
      where: { id, ...(body.quantity < 0 ? { stockQuantity: { gte: -body.quantity } } : {}) },
      data: { stockQuantity: { increment: body.quantity } },
    });
    if (applied.count !== 1) throw new AppError('CONFLICT', 'Not enough stock for this adjustment');
    const after = await tx.menuItem.findUniqueOrThrow({ where: { id } });
    const log = await tx.inventoryLog.create({
      data: { tenantId, menuItemId: id, type: body.type, quantityDelta: body.quantity, balanceAfter: after.stockQuantity, unitCost: body.unitCost ?? null, reason: body.reason, actorId: currentStaff().staffId },
    });
    return { after, log };
  });

  const before = result.after.stockQuantity - body.quantity;
  if (result.after.stockQuantity <= item.lowStockThreshold && before > item.lowStockThreshold) {
    // Low-stock alert to owners and managers (in-app notifications).
    const managers = await db.staff.findMany({ where: { isActive: true, role: { in: ['OWNER', 'MANAGER'] } }, select: { id: true } });
    if (managers.length) {
      await db.notification.createMany({
        data: managers.map((m) => ({
          tenantId,
          staffId: m.id,
          channel: 'IN_APP' as const,
          templateKey: 'low_stock',
          title: `Low stock: ${item.name}`,
          body: `${item.name} is down to ${result.after.stockQuantity} (alert level ${item.lowStockThreshold}).`,
          data: { menuItemId: id },
          status: 'SENT' as const,
        })),
      });
    }
  }
  await audit({ action: 'inventory.adjusted', entityType: 'menu_item', entityId: id, after: { type: body.type, quantity: body.quantity, balanceAfter: result.after.stockQuantity } });
  sendOk(res, { stockQuantity: result.after.stockQuantity, movement: plain(result.log) }, undefined, 201);
});

// ---------- staff in-app notifications ----------
inventoryRouter.get('/notifications', async (_req, res) => {
  const p = requireContext().principal;
  if (p.kind !== 'staff') throw new AppError('FORBIDDEN', 'Staff only');
  const rows = await tenantDb().notification.findMany({ where: { staffId: p.staffId, channel: 'IN_APP' }, orderBy: { createdAt: 'desc' }, take: 50 });
  sendOk(res, { unread: rows.filter((r) => !r.readAt).length, items: plain(rows) });
});

inventoryRouter.post('/notifications/read', async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.string().max(30)).max(100) }).parse(req.body);
  const p = currentStaff();
  const r = await tenantDb().notification.updateMany({ where: { id: { in: ids }, staffId: p.staffId, readAt: null }, data: { readAt: new Date(), status: 'READ' } });
  sendOk(res, { updated: r.count });
});

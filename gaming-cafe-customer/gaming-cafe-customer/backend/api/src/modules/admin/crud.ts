import { Router, type Request } from 'express';
import { z, type ZodType } from 'zod';
import type { Permission } from '@gcs/shared';
import { listQuery } from '@gcs/validation';
import { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantDb, type TenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { requirePermission } from '../auth/middleware.js';

/**
 * Reusable CRUD route factory for Cafe Admin resources. Every route:
 *   validates with the shared Zod schema · enforces RBAC · runs on the tenant-scoped client ·
 *   audits writes · archives (isActive=false) instead of deleting rows that are referenced.
 */
type Row = Record<string, unknown> & { id: string };
interface Delegate {
  findMany(args: unknown): Promise<Row[]>;
  findFirst(args: unknown): Promise<Row | null>;
  count(args: unknown): Promise<number>;
  create(args: unknown): Promise<Row>;
  update(args: unknown): Promise<Row>;
  delete(args: unknown): Promise<Row>;
}

export const idParam = (req: Request) => z.string().regex(/^c[a-z0-9]{20,29}$/, 'Invalid id').parse(req.params.id);

/** JSON-safe copy: Decimals → fixed strings (2 dp unless overridden), Dates → ISO. */
export function plain<T>(value: T, decimals: Record<string, number> = {}): unknown {
  if (value instanceof Prisma.Decimal) return value.toFixed(2);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => plain(v, decimals));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => k !== 'tenantId')
        .map(([k, v]) => [k, v instanceof Prisma.Decimal && decimals[k] !== undefined ? v.toFixed(decimals[k]) : plain(v, decimals)]),
    );
  }
  return value;
}

export interface CrudConfig<TIn> {
  path: string;
  delegate: keyof TenantDb & string;
  entity: string;
  view: Permission;
  manage: Permission;
  schema: ZodType<TIn, unknown>;
  toData?: (input: TIn) => Record<string, unknown> | Promise<Record<string, unknown>>;
  searchFields?: string[];
  orderBy?: Record<string, 'asc' | 'desc'>[];
  include?: Record<string, unknown>;
  decimals?: Record<string, number>;
  extraWhere?: (req: Request) => Record<string, unknown>;
  beforeCreate?: (input: TIn) => Promise<void>;
  beforeWrite?: (input: TIn, id: string | null) => Promise<void>;
  afterWrite?: (row: Row, input: TIn) => Promise<void>;
  archive?: boolean;
}

export function crudRouter<TIn>(cfg: CrudConfig<TIn>): Router {
  const r = Router();
  const d = () => tenantDb()[cfg.delegate] as unknown as Delegate;
  const out = (row: Row) => plain(row, cfg.decimals);
  const orderBy = cfg.orderBy ?? [{ createdAt: 'desc' }];

  r.get(cfg.path, requirePermission(cfg.view), async (req, res) => {
    const q = listQuery.parse(req.query);
    const where: Record<string, unknown> = { ...(cfg.extraWhere?.(req) ?? {}) };
    if (cfg.archive && !q.includeInactive) where.isActive = true;
    if (q.q && cfg.searchFields?.length) where.OR = cfg.searchFields.map((f) => ({ [f]: { contains: q.q } }));
    const [rows, total] = await Promise.all([
      d().findMany({ where, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize, ...(cfg.include ? { include: cfg.include } : {}) }),
      d().count({ where }),
    ]);
    sendOk(res, rows.map(out), { page: q.page, pageSize: q.pageSize, total });
  });

  r.get(`${cfg.path}/:id`, requirePermission(cfg.view), async (req, res) => {
    const row = await d().findFirst({ where: { id: idParam(req) }, ...(cfg.include ? { include: cfg.include } : {}) });
    if (!row) throw new AppError('NOT_FOUND', `${cfg.entity} not found`);
    sendOk(res, out(row));
  });

  r.post(cfg.path, requirePermission(cfg.manage), async (req, res) => {
    const input = cfg.schema.parse(req.body);
    await cfg.beforeCreate?.(input);
    await cfg.beforeWrite?.(input, null);
    const data = { ...(cfg.toData ? await cfg.toData(input) : (input as Record<string, unknown>)), tenantId: requireTenantId() };
    let row = await d().create({ data, ...(cfg.include ? { include: cfg.include } : {}) });
    if (cfg.afterWrite) {
      await cfg.afterWrite(row, input);
      row = (await d().findFirst({ where: { id: row.id }, ...(cfg.include ? { include: cfg.include } : {}) })) ?? row; // reflect hook changes
    }
    await audit({ action: `${cfg.entity}.created`, entityType: cfg.entity, entityId: row.id, after: out(row) });
    sendOk(res, out(row), undefined, 201);
  });

  r.put(`${cfg.path}/:id`, requirePermission(cfg.manage), async (req, res) => {
    const id = idParam(req);
    const before = await d().findFirst({ where: { id } });
    if (!before) throw new AppError('NOT_FOUND', `${cfg.entity} not found`);
    const input = cfg.schema.parse(req.body);
    await cfg.beforeWrite?.(input, id);
    const data = cfg.toData ? await cfg.toData(input) : (input as Record<string, unknown>);
    let row = await d().update({ where: { id }, data, ...(cfg.include ? { include: cfg.include } : {}) });
    if (cfg.afterWrite) {
      await cfg.afterWrite(row, input);
      row = (await d().findFirst({ where: { id }, ...(cfg.include ? { include: cfg.include } : {}) })) ?? row;
    }
    await audit({ action: `${cfg.entity}.updated`, entityType: cfg.entity, entityId: id, before: out(before), after: out(row) });
    sendOk(res, out(row));
  });

  r.delete(`${cfg.path}/:id`, requirePermission(cfg.manage), async (req, res) => {
    const id = idParam(req);
    const before = await d().findFirst({ where: { id } });
    if (!before) throw new AppError('NOT_FOUND', `${cfg.entity} not found`);
    try {
      await d().delete({ where: { id } });
      await audit({ action: `${cfg.entity}.deleted`, entityType: cfg.entity, entityId: id, before: out(before) });
      sendOk(res, { deleted: true, archived: false });
    } catch (err) {
      // Referenced by bookings/orders/etc.: keep history intact and archive instead.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
        if (!cfg.archive) throw new AppError('CONFLICT', `This ${cfg.entity.replace('_', ' ')} is in use and cannot be deleted`);
        await d().update({ where: { id }, data: { isActive: false } });
        await audit({ action: `${cfg.entity}.archived`, entityType: cfg.entity, entityId: id });
        sendOk(res, { deleted: false, archived: true });
        return;
      }
      throw err;
    }
  });
  return r;
}

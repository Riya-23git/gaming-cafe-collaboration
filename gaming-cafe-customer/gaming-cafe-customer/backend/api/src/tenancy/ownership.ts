import { AppError } from '../lib/errors.js';
import type { TenantDb } from './tenant-db.js';

type Delegate = { count(args: { where: { id: { in: string[] } } }): Promise<number> };

/**
 * Explicit foreign-key ownership validation. Call before writes that reference ids from request input,
 * to return a clean 422 instead of a DB FK error. (The composite FKs still enforce this at the DB level.)
 */
export async function assertOwned(db: TenantDb, model: keyof TenantDb & string, ids: Array<string | null | undefined>): Promise<void> {
  const unique = [...new Set(ids.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (unique.length === 0) return;
  const delegate = (db as unknown as Record<string, Delegate>)[model];
  if (!delegate) throw new AppError('INTERNAL_ERROR', `Unknown model delegate ${model}`);
  const found = await delegate.count({ where: { id: { in: unique } } });
  if (found !== unique.length) {
    throw new AppError('CROSS_TENANT_REFERENCE', `One or more referenced ${model} records do not exist`);
  }
}

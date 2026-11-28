import type { Request } from 'express';
import { sha256Hex } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { Prisma } from '../../generated/prisma/client.js';

/**
 * Idempotency-Key support for money-moving requests (pay, top-up, refund). The first request with a key
 * runs; retries with the same key and body get the stored response; the same key with a different body is
 * rejected. Keys are per tenant + scope (which includes the caller) and expire after 24 hours.
 */
export function idempotencyKeyOf(req: Request, required = false): string | undefined {
  const key = req.get('idempotency-key')?.trim();
  if (!key) {
    if (required) throw new AppError('VALIDATION_FAILED', 'Idempotency-Key header is required', [{ path: 'Idempotency-Key', message: 'Required' }]);
    return undefined;
  }
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw new AppError('VALIDATION_FAILED', 'Invalid Idempotency-Key');
  return key;
}

export async function idempotent<T>(scope: string, key: string | undefined, body: unknown, run: () => Promise<{ status: number; data: T }>): Promise<{ status: number; data: T; replayed: boolean }> {
  if (!key) return { ...(await run()), replayed: false };
  const db = tenantDb();
  const requestHash = sha256Hex(`${scope}\n${JSON.stringify(body ?? null)}`);
  const now = new Date();
  try {
    await db.idempotencyKey.create({ data: { tenantId: requireTenantId(), scope, key, requestHash, lockedUntil: new Date(now.getTime() + 60_000), expiresAt: new Date(now.getTime() + 86_400_000) } });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    const existing = await db.idempotencyKey.findFirst({ where: { scope, key } });
    if (!existing) throw new AppError('CONFLICT', 'Please retry');
    if (existing.requestHash !== requestHash) throw new AppError('VALIDATION_FAILED', 'This Idempotency-Key was already used for a different request');
    if (existing.responseStatus !== null) return { status: existing.responseStatus, data: existing.responseBody as T, replayed: true };
    if (existing.lockedUntil && existing.lockedUntil > now) throw new AppError('CONFLICT', 'The same request is already being processed');
    const taken = await db.idempotencyKey.updateMany({ where: { id: existing.id, lockedUntil: existing.lockedUntil }, data: { lockedUntil: new Date(now.getTime() + 60_000) } });
    if (!taken.count) throw new AppError('CONFLICT', 'The same request is already being processed');
  }
  try {
    const result = await run();
    await db.idempotencyKey.updateMany({ where: { scope, key }, data: { responseStatus: result.status, responseBody: result.data as Prisma.InputJsonValue, lockedUntil: null } });
    return { ...result, replayed: false };
  } catch (err) {
    // A failed attempt may be retried with the same key.
    await db.idempotencyKey.deleteMany({ where: { scope, key } });
    throw err;
  }
}

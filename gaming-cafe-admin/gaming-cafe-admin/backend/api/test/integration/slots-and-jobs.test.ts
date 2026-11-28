/**
 * Foundation guarantees that later phases build on:
 *  - booking_slots UNIQUE(tenant, station, slot_start) prevents double booking under real concurrency
 *    (the full availability/hold engine arrives in Phase 5; this proves the DB guard it relies on)
 *  - the same station-time in two different tenants never conflicts
 *  - queue jobs carry and restore the tenant context; tenant-scoped job ids cannot collide
 */
import { randomBytes } from 'node:crypto';
import { atomicSlotsFor } from '@gcs/shared';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { requireTenantId, runAsTenant } from '../../src/tenancy/context.js';
import { createQueue, createWorker, enqueueTenantJob, tenantProcessor, type TenantJobData } from '../../src/tenancy/queue.js';
import { loadTenantSnapshot } from '../../src/tenancy/resolver.js';
import { tenantDb } from '../../src/tenancy/tenant-db.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

let A: TenantFixture;
let B: TenantFixture;

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha');
  B = await createTenantFixture('bravo');
});

afterAll(async () => {
  await disconnectPrisma();
  await disconnectRedis();
});

/** Minimal "reserve" used only to exercise the constraint: booking + its atomic slots in one transaction. */
async function reserve(f: TenantFixture, stationId: string, startIso: string, minutes: number): Promise<string> {
  const snap = (await loadTenantSnapshot(f.tenantId))!;
  return runAsTenant(snap, () =>
    tenantDb().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      const startAt = new Date(startIso);
      const booking = await tx.booking.create({
        data: {
          tenantId, bookingNumber: `T-${randomBytes(6).toString('hex')}`, branchId: f.branchId, stationId, userId: f.userId,
          startAt, endAt: new Date(startAt.getTime() + minutes * 60_000), durationMinutes: minutes,
          subtotal: '150.00', total: '150.00', advanceRequired: '150.00', pricingSnapshot: {}, qrToken: randomBytes(16).toString('hex'),
        },
      });
      await tx.bookingSlot.createMany({ data: atomicSlotsFor(startAt, minutes).map((slotStart) => ({ tenantId, stationId, bookingId: booking.id, slotStart })) });
      return booking.id;
    }),
  );
}

describe('double-booking protection at the database level', () => {
  it('only one of 10 concurrent reservations for the same slot succeeds', async () => {
    const station = A.stationIds[0]!;
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => reserve(A, station, '2026-12-05T12:00:00.000Z', 60)));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(9);
    for (const f of failed) expect(f.reason).toMatchObject({ code: 'P2002' });
    // Losers' bookings were rolled back with their transaction — no orphan HELD bookings.
    const bookings = await basePrisma().booking.count({ where: { tenantId: A.tenantId, stationId: station } });
    expect(bookings).toBe(1);
    expect(await basePrisma().bookingSlot.count({ where: { tenantId: A.tenantId, stationId: station } })).toBe(4);
  });

  it('partially overlapping bookings conflict; adjacent ones do not', async () => {
    const station = A.stationIds[1]!;
    await reserve(A, station, '2026-12-05T10:00:00.000Z', 60);
    await expect(reserve(A, station, '2026-12-05T10:45:00.000Z', 30)).rejects.toMatchObject({ code: 'P2002' });
    await expect(reserve(A, station, '2026-12-05T11:00:00.000Z', 30)).resolves.toBeTypeOf('string');
  });

  it("the same time on another tenant's station never conflicts", async () => {
    await expect(reserve(B, B.stationIds[0]!, '2026-12-05T12:00:00.000Z', 60)).resolves.toBeTypeOf('string');
  });

  it('CHECK constraints reject impossible bookings', async () => {
    await expect(reserve(A, A.stationIds[0]!, '2026-12-06T10:00:00.000Z', 0)).rejects.toThrow();
  });
});

describe('tenant-aware background jobs', () => {
  it('stamps tenantId from context and restores it in the worker', async () => {
    const queueName = `test-${randomBytes(4).toString('hex')}`;
    const queue = createQueue<{ stationId: string }>(queueName);
    const seen: Array<{ jobTenant: string; ctxTenant: string; visibleStations: number }> = [];
    const worker = createWorker<{ stationId: string }, void>(
      queueName,
      tenantProcessor(loadTenantSnapshot, async (job: Job<TenantJobData<{ stationId: string }>>) => {
        seen.push({ jobTenant: job.data.tenantId, ctxTenant: requireTenantId(), visibleStations: await tenantDb().station.count() });
      }),
      1,
    );
    try {
      const snapA = (await loadTenantSnapshot(A.tenantId))!;
      const snapB = (await loadTenantSnapshot(B.tenantId))!;
      const jobA = await runAsTenant(snapA, () => enqueueTenantJob(queue, 'sync', { stationId: 'x' }, { jobId: 'same-id' }));
      const jobB = await runAsTenant(snapB, () => enqueueTenantJob(queue, 'sync', { stationId: 'x' }, { jobId: 'same-id' }));
      expect(jobA.id).not.toBe(jobB.id); // tenant-prefixed ids: no cross-tenant dedup collisions
      await expect(enqueueTenantJob(queue, 'sync', { stationId: 'x' })).rejects.toMatchObject({ code: 'TENANT_CONTEXT_MISSING' });

      const deadline = Date.now() + 10_000;
      while (seen.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      expect(seen).toHaveLength(2);
      for (const s of seen) expect(s.ctxTenant).toBe(s.jobTenant);
      expect(seen.find((s) => s.jobTenant === A.tenantId)?.visibleStations).toBe(A.stationIds.length);
      expect(seen.find((s) => s.jobTenant === B.tenantId)?.visibleStations).toBe(B.stationIds.length);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it('skips jobs for suspended tenants', async () => {
    await basePrisma().tenant.update({ where: { id: B.tenantId }, data: { status: 'SUSPENDED' } });
    let ran = false;
    const proc = tenantProcessor(
      async (id) => ({ ...(await loadTenantSnapshot(id))!, status: 'SUSPENDED' as const }),
      async () => {
        ran = true;
      },
    );
    await proc({ data: { tenantId: B.tenantId, payload: {} }, id: '1', queueName: 'q' } as never, 'token');
    expect(ran).toBe(false);
  });
});

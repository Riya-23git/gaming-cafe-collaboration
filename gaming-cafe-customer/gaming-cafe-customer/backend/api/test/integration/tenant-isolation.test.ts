/**
 * Mandatory scenario 1: Tenant A cannot access Tenant B — verified at three layers:
 *   (1) HTTP: host-based resolution ignores any client-supplied tenant identifiers,
 *   (2) data layer: the tenant-aware Prisma client confines every operation,
 *   (3) database: composite (tenant_id, x_id) foreign keys reject cross-tenant references.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { AppError } from '../../src/lib/errors.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { disconnectRedis } from '../../src/lib/redis.js';
import { runAsTenant } from '../../src/tenancy/context.js';
import { assertOwned } from '../../src/tenancy/ownership.js';
import { platformDb, withPlatformAccess } from '../../src/tenancy/platform-db.js';
import { loadTenantSnapshot } from '../../src/tenancy/resolver.js';
import { tenantDb } from '../../src/tenancy/tenant-db.js';
import { createTenantFixture, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let B: TenantFixture;

async function asTenant<T>(f: TenantFixture, fn: () => Promise<T>): Promise<T> {
  const snap = await loadTenantSnapshot(f.tenantId);
  return runAsTenant(snap!, fn);
}

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha', { stationCount: 3 });
  B = await createTenantFixture('bravo', { stationCount: 2 });
});

afterAll(async () => {
  await disconnectPrisma();
  await disconnectRedis();
});

describe('HTTP layer — tenant is resolved from Host only', () => {
  it('each host sees only its own stations and games', async () => {
    const ra = await request(app).get('/api/v1/public/stations').set('Host', A.host).expect(200);
    const rb = await request(app).get('/api/v1/public/stations').set('Host', B.host).expect(200);
    expect(ra.body.data.map((s: { id: string }) => s.id).sort()).toEqual([...A.stationIds].sort());
    expect(rb.body.data.map((s: { id: string }) => s.id).sort()).toEqual([...B.stationIds].sort());

    const ga = await request(app).get('/api/v1/public/games').set('Host', A.host).expect(200);
    expect(ga.body.data.map((g: { title: string }) => g.title)).toEqual(['alpha exclusive game']);
  });

  it('ignores tenant ids smuggled via query, headers or forwarded host', async () => {
    const res = await request(app)
      .get('/api/v1/public/stations')
      .query({ tenantId: B.tenantId, tenant_id: B.tenantId })
      .set('Host', A.host)
      .set('X-Tenant-Id', B.tenantId)
      .set('X-Forwarded-Host', B.host)
      .expect(200);
    expect(res.body.data.every((s: { id: string }) => A.stationIds.includes(s.id))).toBe(true);
  });

  it("filtering by another tenant's branch returns nothing", async () => {
    const res = await request(app).get('/api/v1/public/stations').query({ branchId: B.branchId }).set('Host', A.host).expect(200);
    expect(res.body.data).toEqual([]);
  });

  it('bootstrap returns the host tenant only', async () => {
    const res = await request(app).get('/api/v1/public/bootstrap').set('Host', B.host).expect(200);
    expect(res.body.data.tenant.slug).toBe('bravo');
    expect(res.body.data.branches.map((b: { id: string }) => b.id)).toEqual([B.branchId]);
    expect(JSON.stringify(res.body)).not.toContain(A.tenantId);
  });
});

describe('Data layer — tenant-aware Prisma client', () => {
  it("cannot read another tenant's row even by primary key", async () => {
    const leaked = await asTenant(A, () => tenantDb().station.findUnique({ where: { id: B.stationIds[0]! } }));
    expect(leaked).toBeNull();
    const count = await asTenant(A, () => tenantDb().station.count());
    expect(count).toBe(3);
  });

  it("cannot update or delete another tenant's rows", async () => {
    await expect(asTenant(A, () => tenantDb().station.update({ where: { id: B.stationIds[0]! }, data: { name: 'pwned' } }))).rejects.toMatchObject({ code: 'P2025' });
    const many = await asTenant(A, () => tenantDb().station.updateMany({ where: { id: { in: B.stationIds } }, data: { name: 'pwned' } }));
    expect(many.count).toBe(0);
    const del = await asTenant(A, () => tenantDb().user.deleteMany({ where: { id: B.userId } }));
    expect(del.count).toBe(0);
    const still = await basePrisma().station.findUniqueOrThrow({ where: { id: B.stationIds[0]! } });
    expect(still.name).not.toBe('pwned');
  });

  it('rejects writes that name another tenant', async () => {
    await expect(
      asTenant(A, () => tenantDb().game.create({ data: { tenantId: B.tenantId, title: 'x', slug: 'x', genre: 'ACTION', supportedConsoles: [] } })),
    ).rejects.toThrow(AppError);
    await expect(asTenant(A, () => tenantDb().station.findMany({ where: { tenantId: B.tenantId } }))).rejects.toThrow(/Cross-tenant/);
  });

  it("rejects references to another tenant's records (ownership validation + DB FK)", async () => {
    // Explicit ownership validation gives a clean error…
    await expect(asTenant(A, () => assertOwned(tenantDb(), 'branch', [B.branchId]))).rejects.toMatchObject({ code: 'CROSS_TENANT_REFERENCE' });
    await expect(asTenant(A, () => assertOwned(tenantDb(), 'branch', [A.branchId]))).resolves.toBeUndefined();
    // …and the composite FK blocks it at the database even if validation were skipped.
    await expect(
      asTenant(A, () =>
        tenantDb().station.create({
          data: { tenantId: A.tenantId, branchId: B.branchId, name: 'x', code: 'X1', consoleType: 'PS5', basePricePerHour: '1.00', features: [], specifications: {}, images: [] },
        }),
      ),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('the database itself rejects cross-tenant foreign keys (even via the unscoped client)', async () => {
    await expect(
      basePrisma().booking.create({
        data: {
          tenantId: A.tenantId, bookingNumber: 'BK-X', branchId: A.branchId, stationId: B.stationIds[0]!, userId: A.userId,
          startAt: new Date('2026-12-01T10:00:00Z'), endAt: new Date('2026-12-01T11:00:00Z'), durationMinutes: 60,
          subtotal: '150.00', total: '150.00', advanceRequired: '150.00', pricingSnapshot: {}, qrToken: 'qr-x',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('nested includes stay inside the tenant', async () => {
    const branches = await asTenant(A, () => tenantDb().branch.findMany({ include: { stations: true } }));
    expect(branches).toHaveLength(1);
    expect(branches[0]!.stations.map((s) => s.id).sort()).toEqual([...A.stationIds].sort());
  });

  it('interactive transactions are scoped too', async () => {
    const ids = await asTenant(A, () => tenantDb().$transaction(async (tx) => (await tx.station.findMany({ select: { id: true } })).map((s) => s.id)));
    expect(ids.sort()).toEqual([...A.stationIds].sort());
  });

  it('blocks raw SQL and platform models on the tenant client', async () => {
    await expect(asTenant(A, () => tenantDb().$queryRaw`SELECT * FROM stations`)).rejects.toThrow(/Raw SQL/);
    await expect(asTenant(A, () => tenantDb().$executeRawUnsafe('DELETE FROM stations'))).rejects.toThrow(/Raw SQL/);
    await expect(asTenant(A, () => tenantDb().tenant.findMany())).rejects.toThrow(/Platform model/);
  });

  it('refuses to run tenant queries without a tenant context', async () => {
    await expect(tenantDb().station.findMany()).rejects.toMatchObject({ code: 'TENANT_CONTEXT_MISSING' });
  });
});

describe('Platform access path', () => {
  it('requires an explicit grant and drops tenant context', async () => {
    expect(() => platformDb()).toThrow(/explicit platform access/);
    const total = await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'test' }, reason: 'isolation test' }, () => platformDb().station.count());
    expect(total).toBe(5);
    await asTenant(A, async () => {
      await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'test' }, reason: 'nested' }, async () => {
        await expect(tenantDb().station.count()).rejects.toMatchObject({ code: 'TENANT_CONTEXT_MISSING' });
      });
    });
  });
});

import { randomBytes } from 'node:crypto';
import { basePrisma } from '../../src/lib/prisma.js';
import { redisReady } from '../../src/lib/redis.js';

export const PLATFORM = 'yourplatform.test';

/** Truncate every application table (test DB only — guarded in global-setup). */
export async function resetDatabase(): Promise<void> {
  const db = basePrisma();
  const tables = await db.$queryRaw<Array<{ t: string }>>`
    SELECT table_name AS t FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_name <> '_prisma_migrations'`;
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
    for (const { t } of tables) await tx.$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
    await tx.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
    // ~70 TRUNCATEs take longer than Prisma's 5 s default on slower databases (e.g. Docker on Windows).
  }, { timeout: 120_000, maxWait: 30_000 });
  await (await redisReady()).flushdb();
}

export interface TenantFixture {
  tenantId: string;
  slug: string;
  host: string;
  branchId: string;
  stationIds: string[];
  userId: string;
}

export async function createTenantFixture(
  slug: string,
  opts: { status?: 'ACTIVE' | 'TRIAL' | 'SUSPENDED' | 'PENDING' | 'CANCELLED'; trialEndsAt?: Date; stationCount?: number } = {},
): Promise<TenantFixture> {
  const db = basePrisma();
  const plan =
    (await db.plan.findUnique({ where: { code: 'TEST' } })) ??
    (await db.plan.create({
      data: { code: 'TEST', name: 'Test', monthlyPrice: '0.00', annualPrice: '0.00', maxBranches: 5, maxStations: 50, maxStaff: 10, maxCustomers: 100, storageLimitMb: 100, features: {} },
    }));
  const tenant = await db.tenant.create({
    data: {
      slug,
      name: `Cafe ${slug}`,
      status: opts.status ?? 'ACTIVE',
      planId: plan.id,
      supportedLocales: ['en', 'ta'],
      ...(opts.trialEndsAt ? { trialEndsAt: opts.trialEndsAt } : {}),
    },
  });
  await db.tenantDomain.create({
    data: { tenantId: tenant.id, hostname: `${slug}.${PLATFORM}`, type: 'SUBDOMAIN', isPrimary: true, status: 'VERIFIED', verificationToken: randomBytes(8).toString('hex') },
  });
  const branch = await db.branch.create({
    data: { tenantId: tenant.id, name: `${slug} branch`, slug: 'main', addressLine1: 'Addr', city: 'Chennai', state: 'TN', postalCode: '600001', openingHours: {} },
  });
  const stationIds: string[] = [];
  for (let i = 0; i < (opts.stationCount ?? 2); i++) {
    const s = await db.station.create({
      data: {
        tenantId: tenant.id, branchId: branch.id, name: `${slug}-station-${i}`, code: `S${i}`, consoleType: i % 2 ? 'PC' : 'PS5',
        basePricePerHour: '150.00', features: [], specifications: {}, images: [],
      },
    });
    stationIds.push(s.id);
  }
  const user = await db.user.create({ data: { tenantId: tenant.id, phone: '+919876543210', referralCode: `R${slug.slice(0, 8)}`.toUpperCase() } });
  await db.game.create({ data: { tenantId: tenant.id, title: `${slug} exclusive game`, slug: `${slug}-game`, genre: 'ACTION', supportedConsoles: ['PS5'] } });
  return { tenantId: tenant.id, slug, host: `${slug}.${PLATFORM}`, branchId: branch.id, stationIds, userId: user.id };
}

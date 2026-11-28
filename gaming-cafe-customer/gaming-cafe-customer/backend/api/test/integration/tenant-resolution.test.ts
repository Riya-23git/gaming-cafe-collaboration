/**
 * Mandatory scenario 14: tenant custom domain resolves correctly — plus status handling,
 * host-header spoofing and cache invalidation.
 */
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import * as redisLib from '../../src/lib/redis.js';
import { invalidateTenantCache } from '../../src/tenancy/resolver.js';
import { createTenantFixture, PLATFORM, resetDatabase, type TenantFixture } from './fixtures.js';

const app = createApp();
let A: TenantFixture;
let B: TenantFixture;

beforeAll(async () => {
  await resetDatabase();
  A = await createTenantFixture('alpha');
  B = await createTenantFixture('bravo');
  await createTenantFixture('suspended', { status: 'SUSPENDED' });
  await createTenantFixture('pending', { status: 'PENDING' });
  await createTenantFixture('trialover', { status: 'TRIAL', trialEndsAt: new Date(Date.now() - 86_400_000) });
  await createTenantFixture('trialok', { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 86_400_000) });
  const db = basePrisma();
  await db.tenantDomain.create({ data: { tenantId: A.tenantId, hostname: 'www.killerzone.in', type: 'CUSTOM', status: 'VERIFIED', verificationToken: randomBytes(8).toString('hex') } });
  await db.tenantDomain.create({ data: { tenantId: B.tenantId, hostname: 'www.unverified-cafe.in', type: 'CUSTOM', status: 'PENDING_VERIFICATION', verificationToken: randomBytes(8).toString('hex') } });
});

afterAll(async () => {
  await disconnectPrisma();
  await redisLib.disconnectRedis();
});

const bootstrap = (host: string) => request(app).get('/api/v1/public/bootstrap').set('Host', host);

describe('custom domains', () => {
  it('a verified custom domain resolves to its tenant', async () => {
    const res = await bootstrap('www.killerzone.in').expect(200);
    expect(res.body.data.tenant.id).toBe(A.tenantId);
  });

  it('is case- and port-insensitive', async () => {
    const res = await bootstrap('WWW.KillerZone.in:443').expect(200);
    expect(res.body.data.tenant.id).toBe(A.tenantId);
  });

  it('an unverified custom domain does not resolve', async () => {
    const res = await bootstrap('www.unverified-cafe.in').expect(404);
    expect(res.body.error.code).toBe('TENANT_NOT_FOUND');
  });
});

describe('tenant status enforcement', () => {
  it.each([
    ['suspended', 403, 'TENANT_SUSPENDED'],
    ['pending', 404, 'TENANT_NOT_FOUND'],
    ['trialover', 402, 'TENANT_INACTIVE'],
  ])('%s tenant → %i %s', async (slug, status, code) => {
    const res = await bootstrap(`${slug}.${PLATFORM}`).expect(status);
    expect(res.body.error.code).toBe(code);
  });

  it('an active trial is served', async () => {
    await bootstrap(`trialok.${PLATFORM}`).expect(200);
  });

  it('suspension takes effect immediately after cache invalidation', async () => {
    await bootstrap(B.host).expect(200); // warm cache
    await basePrisma().tenant.update({ where: { id: B.tenantId }, data: { status: 'SUSPENDED' } });
    await invalidateTenantCache(B.tenantId, [B.host]);
    await bootstrap(B.host).expect(403);
    await basePrisma().tenant.update({ where: { id: B.tenantId }, data: { status: 'ACTIVE' } });
    await invalidateTenantCache(B.tenantId, [B.host]);
    await bootstrap(B.host).expect(200);
  });
});

describe('host header validation', () => {
  it.each([
    ['unknown tenant', `nobody.${PLATFORM}`],
    ['reserved subdomain', `api.${PLATFORM}`],
    ['nested subdomain', `x.alpha.${PLATFORM}`],
    ['raw IP', '10.0.0.1'],
    ['garbage', 'evil.com/@alpha.yourplatform.test'],
    ['unknown custom domain', 'attacker.example'],
  ])('%s → 404', async (_label, host) => {
    const res = await bootstrap(host).expect(404);
    expect(res.body.ok).toBe(false);
  });

  it('platform hosts do not serve tenant routes', async () => {
    await bootstrap(`platform.${PLATFORM}`).expect(404);
    await bootstrap(PLATFORM).expect(404);
  });
});

describe('resilience', () => {
  it('falls back to the database when Redis is unavailable', async () => {
    await invalidateTenantCache(A.tenantId, [A.host]);
    redisLib.redis().disconnect(); // simulate an outage: commands now fail fast (offline queue disabled)
    try {
      const res = await bootstrap(A.host).expect(200);
      expect(res.body.data.tenant.id).toBe(A.tenantId);
    } finally {
      await redisLib.disconnectRedis(); // next call creates a fresh connection
    }
  });

  it('returns a consistent error envelope with a request id', async () => {
    const res = await request(app).get('/api/v1/public/nope').set('Host', A.host).expect(404);
    expect(res.body).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('readiness reports database and redis', async () => {
    const res = await request(app).get('/api/health/ready').expect(200);
    expect(res.body.data.checks).toEqual({ database: 'up', redis: 'up' });
  });
});

describe('cache correctness', () => {
  it('a negative custom-domain lookup never shadows a later verification', async () => {
    const host = 'play.newcafe.in';
    await bootstrap(host).expect(404); // negatively cached
    await basePrisma().tenantDomain.create({ data: { tenantId: A.tenantId, hostname: host, type: 'CUSTOM', status: 'VERIFIED', verificationToken: 'tok' } });
    await invalidateTenantCache(A.tenantId, [host]);
    const res = await bootstrap(host).expect(200);
    expect(res.body.data.tenant.id).toBe(A.tenantId);
  });
});

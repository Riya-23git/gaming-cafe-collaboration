/**
 * Phase 8 monitoring and error handling: metrics exposure rules, the System status snapshot (services, worker
 * heartbeat, queues with failures, integrity), retrying failed jobs, readiness, and the worker heartbeat.
 */
import { Queue } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/http/app.js';
import { basePrisma, disconnectPrisma } from '../../src/lib/prisma.js';
import { createBullConnection, disconnectRedis, redis } from '../../src/lib/redis.js';
import { runIntegrityAudit } from '../../src/modules/audit/integrity.js';
import { closeMessagingQueues, startMessagingWorkers } from '../../src/modules/messaging/delivery.js';
import { closeMonitoringQueues } from '../../src/modules/system/monitoring.js';
import { beat, HEARTBEAT_KEY } from '../../src/modules/system/scheduler.js';
import { totpNow, waitForCode } from './auth-helpers.js';
import { createTenantFixture, PLATFORM, resetDatabase } from './fixtures.js';

const app = createApp();
const PH = `platform.${PLATFORM}`;
let token = '';
let stopWorkers: () => Promise<void>;
const queue = new Queue('platform-mail', { connection: createBullConnection() });

beforeAll(async () => {
  await resetDatabase();
  await createTenantFixture('mon');
  const role = await basePrisma().platformRole.create({ data: { code: 'SUPER_ADMIN', name: 'Super Admin', permissions: ['*'] } });
  await basePrisma().platformAdmin.create({ data: { email: 'ops@platform.test', name: 'Ops', roleId: role.id } });
  stopWorkers = startMessagingWorkers();
  const t0 = Date.now();
  const r = await request(app).post('/api/v1/platform/auth/otp/request').set('Host', PH).send({ email: 'ops@platform.test' }).expect(202);
  const v = await request(app).post('/api/v1/platform/auth/otp/verify').set('Host', PH).send({ email: 'ops@platform.test', requestId: r.body.data.requestId, code: await waitForCode('ops@platform.test', t0) }).expect(200);
  token = (await request(app).post('/api/v1/platform/auth/mfa').set('Host', PH).send({ mfaToken: v.body.data.mfaToken, code: totpNow(v.body.data.secret) }).expect(200)).body.data.accessToken;
});

afterAll(async () => {
  await queue.close();
  await stopWorkers();
  await closeMessagingQueues();
  await closeMonitoringQueues();
  await disconnectPrisma();
  await disconnectRedis();
});

describe('metrics', () => {
  it('served on the internal network in Prometheus format, refused through a proxy hop', async () => {
    await request(app).get('/api/v1/public/bootstrap').set('Host', `mon.${PLATFORM}`).expect(200);
    const m = await request(app).get('/api/internal/metrics').expect(200);
    expect(m.headers['content-type']).toMatch(/text\/plain/);
    expect(m.text).toMatch(/gcs_http_request_duration_seconds_count\{method="GET",route="\/api\/v1\/public\/bootstrap",status="2xx"\} \d+/);
    expect(m.text).toMatch(/gcs_queue_jobs\{queue="notifications",state="waiting"\}/);
    expect(m.text).toContain('gcs_process_resident_memory_bytes');
    // Route templates, never raw ids, so label cardinality stays bounded.
    await request(app).get('/api/v1/admin/bookings/cabcdefabcdefabcdefabcdef').set('Host', `mon.${PLATFORM}`);
    expect((await request(app).get('/api/internal/metrics')).text).not.toContain('cabcdefabcdefabcdefabcdef');
    await request(app).get('/api/internal/metrics').set('X-Forwarded-For', '203.0.113.5').expect(403);
  });
});

describe('System status', () => {
  it('needs a platform admin; shows services, worker heartbeat, queues and the integrity summary', async () => {
    await request(app).get('/api/v1/platform/system').set('Host', PH).expect(401);
    await redis().del(HEARTBEAT_KEY());
    let s = (await request(app).get('/api/v1/platform/system').set('Host', PH).set('Authorization', `Bearer ${token}`).expect(200)).body.data;
    expect(s.services).toMatchObject({ database: { status: 'up' }, redis: { status: 'up' } });
    expect(s.worker).toMatchObject({ lastBeat: null, healthy: false });
    expect(s.integrity).toBeNull();
    await beat();
    await runIntegrityAudit();
    s = (await request(app).get('/api/v1/platform/system').set('Host', PH).set('Authorization', `Bearer ${token}`).expect(200)).body.data;
    expect(s.worker.healthy).toBe(true);
    expect(s.integrity).toMatchObject({ tenants: 1, errors: 0 });
    expect(s.queues.map((q: { name: string }) => q.name)).toEqual(['notifications', 'platform-mail', 'bookings']);
  });

  it('lists failed jobs and retries them on request (audited)', async () => {
    const job = await queue.add('mail', { to: 'x@example.com', subject: 's', textEnc: 'not-decryptable' }, { attempts: 1 });
    for (let i = 0; i < 100 && !(await job.isFailed()); i++) await new Promise((r) => setTimeout(r, 50));
    expect(await job.isFailed()).toBe(true);
    const s = (await request(app).get('/api/v1/platform/system').set('Host', PH).set('Authorization', `Bearer ${token}`).expect(200)).body.data;
    const mail = s.queues.find((q: { name: string }) => q.name === 'platform-mail');
    expect(mail.counts.failed).toBeGreaterThanOrEqual(1);
    expect(mail.recentFailures[0]).toMatchObject({ name: 'mail' });
    await request(app).post('/api/v1/platform/system/queues/unknown/retry').set('Host', PH).set('Authorization', `Bearer ${token}`).expect(422);
    const r = await request(app).post('/api/v1/platform/system/queues/platform-mail/retry').set('Host', PH).set('Authorization', `Bearer ${token}`).expect(200);
    expect(r.body.data.retried).toBeGreaterThanOrEqual(1);
    expect(await basePrisma().platformAuditLog.count({ where: { action: 'system.jobs_retried' } })).toBe(1);
  });
});

describe('readiness', () => {
  it('reports ready with the database and Redis up', async () => {
    const r = await request(app).get('/api/health/ready').expect(200);
    expect(r.body.data).toMatchObject({ status: 'ready', checks: { database: 'up', redis: 'up' } });
  });
});

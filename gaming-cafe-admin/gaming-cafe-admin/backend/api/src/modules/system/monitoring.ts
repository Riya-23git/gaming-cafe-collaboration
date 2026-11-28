import { performance } from 'node:perf_hooks';
import { Queue } from 'bullmq';
import type { RequestHandler } from 'express';
import client from 'prom-client';
import { env } from '../../config/env.js';
import { pingDatabase } from '../health/routes.js';
import { createBullConnection, redis } from '../../lib/redis.js';
import { INTEGRITY_KEY, type IntegrityReport } from '../audit/integrity.js';
import { BOOKINGS_QUEUE } from '../booking/jobs.js';
import { NOTIFICATIONS_QUEUE, PLATFORM_MAIL_QUEUE } from '../messaging/delivery.js';
import { lastWorkerBeat } from './scheduler.js';

/**
 * Monitoring (Phase 8):
 *  - Prometheus metrics (HTTP latency by route template, queue backlog and failures, worker heartbeat age, integrity
 *    findings, Node process metrics) at /api/internal/metrics: Docker network or METRICS_TOKEN only, never public;
 *  - a detailed status snapshot for the Super Admin's System status page;
 *  - retrying failed background jobs from that page.
 */

export const QUEUES = [NOTIFICATIONS_QUEUE, PLATFORM_MAIL_QUEUE, BOOKINGS_QUEUE] as const;
const queues = new Map<string, Queue>();
const queueOf = (name: string) => {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: createBullConnection() });
    queues.set(name, q);
  }
  return q;
};
export async function closeMonitoringQueues(): Promise<void> {
  await Promise.allSettled([...queues.values()].map((q) => q.close()));
  queues.clear();
}

/* ------------------------------------------------------------------ metrics ----------------------------------------- */

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: 'gcs_' });

const httpDuration = new client.Histogram({
  name: 'gcs_http_request_duration_seconds',
  help: 'API request duration by method, route template and status class',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});
const queueJobs = new client.Gauge({ name: 'gcs_queue_jobs', help: 'Background jobs by queue and state', labelNames: ['queue', 'state'] as const, registers: [registry] });
const workerAge = new client.Gauge({ name: 'gcs_worker_heartbeat_age_seconds', help: 'Seconds since a worker last reported in (-1: never)', registers: [registry] });
const integrityFindings = new client.Gauge({ name: 'gcs_integrity_findings', help: 'Findings of the last payment & ledger integrity audit', labelNames: ['severity'] as const, registers: [registry] });
const integrityAge = new client.Gauge({ name: 'gcs_integrity_audit_age_seconds', help: 'Seconds since the last integrity audit (-1: never)', registers: [registry] });

/** Records request duration with the matched route template (never the raw URL, so ids don't explode cardinality). */
export const metricsMiddleware: RequestHandler = (req, res, next) => {
  const start = performance.now();
  res.on('finish', () => {
    const route = (req.route as { path?: string } | undefined)?.path;
    const template = route ? `${req.baseUrl}${route}` : req.baseUrl || 'unmatched';
    httpDuration.observe({ method: req.method, route: template.slice(0, 120), status: `${Math.floor(res.statusCode / 100)}xx` }, (performance.now() - start) / 1000);
  });
  next();
};

async function refreshGauges(): Promise<void> {
  await Promise.all(
    QUEUES.map(async (name) => {
      const c = await queueOf(name).getJobCounts('waiting', 'active', 'delayed', 'failed');
      for (const [state, n] of Object.entries(c)) queueJobs.set({ queue: name, state }, n);
    }),
  );
  const beat = await lastWorkerBeat();
  workerAge.set(beat ? Math.round((Date.now() - Date.parse(beat.at)) / 1000) : -1);
  const raw = await redis().get(INTEGRITY_KEY());
  const report = raw ? (JSON.parse(raw) as IntegrityReport) : null;
  integrityFindings.set({ severity: 'error' }, report?.errors ?? 0);
  integrityFindings.set({ severity: 'warning' }, report?.warnings ?? 0);
  integrityAge.set(report ? Math.round((Date.now() - Date.parse(report.at)) / 1000) : -1);
}

const isPrivate = (ip: string | undefined) => Boolean(ip && /^(::1|127\.|::ffff:127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::ffff:(10|172\.(1[6-9]|2\d|3[01])|192\.168)\.)/.test(ip));

/** GET /api/internal/metrics — Prometheus text format. Docker network (no proxy hop) or `Bearer METRICS_TOKEN`. */
export const metricsHandler: RequestHandler = async (req, res) => {
  const token = env().METRICS_TOKEN;
  const direct = isPrivate(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];
  if (!direct && !(token && req.headers.authorization === `Bearer ${token}`)) {
    res.status(403).end();
    return;
  }
  try {
    await refreshGauges();
  } catch {
    // Metrics must still be served when Redis is down (process metrics show the problem).
  }
  res.setHeader('Content-Type', registry.contentType);
  res.send(await registry.metrics());
};

/* ------------------------------------------------------------------ status snapshot --------------------------------- */

const timed = async <T>(fn: () => Promise<T>) => {
  const t = performance.now();
  try {
    await fn();
    return { status: 'up' as const, ms: Math.round(performance.now() - t) };
  } catch (err) {
    return { status: 'down' as const, ms: Math.round(performance.now() - t), error: (err as Error).message.slice(0, 200) };
  }
};

export async function systemStatus() {
  const [database, cache] = await Promise.all([timed(() => pingDatabase()), timed(() => redis().ping())]);
  const queueStats = await Promise.all(
    QUEUES.map(async (name) => {
      try {
        const q = queueOf(name);
        const [counts, failed] = await Promise.all([q.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'), q.getFailed(0, 9)]);
        return {
          name,
          counts,
          recentFailures: failed.map((j) => ({ id: j.id, name: j.name, tenantId: (j.data as { tenantId?: string } | undefined)?.tenantId ?? null, reason: (j.failedReason ?? '').slice(0, 300), attempts: j.attemptsMade, at: j.finishedOn ? new Date(j.finishedOn).toISOString() : null })),
        };
      } catch (err) {
        return { name, counts: null, recentFailures: [], error: (err as Error).message.slice(0, 200) };
      }
    }),
  );
  const beat = await lastWorkerBeat().catch(() => null);
  const ageSec = beat ? Math.round((Date.now() - Date.parse(beat.at)) / 1000) : null;
  const raw = await redis().get(INTEGRITY_KEY()).catch(() => null);
  const integrity = raw ? (JSON.parse(raw) as IntegrityReport) : null;
  const mem = process.memoryUsage();
  return {
    at: new Date().toISOString(),
    services: { database, redis: cache },
    worker: { lastBeat: beat, ageSeconds: ageSec, healthy: ageSec !== null && ageSec < 120 },
    queues: queueStats,
    integrity: integrity && { at: integrity.at, tenants: integrity.tenants, errors: integrity.errors, warnings: integrity.warnings, byTenant: integrity.byTenant.map((t) => ({ slug: t.slug, findings: t.findings.slice(0, 20) })) },
    process: { uptimeSeconds: Math.round(process.uptime()), rssMb: Math.round(mem.rss / 1_048_576), heapUsedMb: Math.round(mem.heapUsed / 1_048_576), node: process.version, env: env().NODE_ENV },
  };
}

/** Re-queue failed jobs of one queue (after fixing the cause, e.g. WhatsApp credentials). Returns how many. */
export async function retryFailedJobs(name: string, limit = 500): Promise<number> {
  if (!(QUEUES as readonly string[]).includes(name)) return 0;
  const failed = await queueOf(name).getFailed(0, limit - 1);
  let n = 0;
  for (const j of failed) {
    try {
      await j.retry();
      n += 1;
    } catch {
      // A job removed meanwhile is fine to skip.
    }
  }
  return n;
}

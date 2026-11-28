import { hostname } from 'node:os';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { platformKey } from '../../tenancy/keys.js';
import { INTEGRITY_KEY, runIntegrityAudit } from '../audit/integrity.js';

/**
 * Platform-level background duties of the worker process:
 *  - a heartbeat every 30 s (System status and /api/health/ready show whether a worker is alive);
 *  - the payment & ledger integrity audit once a day, guarded by a Redis lock so only one worker runs it.
 */
export const HEARTBEAT_KEY = () => platformKey('worker', 'heartbeat');
const HEARTBEAT_MS = 30_000;
const AUDIT_EVERY_MS = 24 * 3_600_000;

export async function beat(): Promise<void> {
  await redis().set(HEARTBEAT_KEY(), JSON.stringify({ at: new Date().toISOString(), host: hostname(), pid: process.pid }), 'EX', 180);
}

export async function lastWorkerBeat(): Promise<{ at: string; host: string; pid: number } | null> {
  const raw = await redis().get(HEARTBEAT_KEY());
  return raw ? (JSON.parse(raw) as { at: string; host: string; pid: number }) : null;
}

async function maybeAudit(now = new Date()): Promise<void> {
  const last = await redis().get(INTEGRITY_KEY());
  if (last && now.getTime() - Date.parse((JSON.parse(last) as { at: string }).at) < AUDIT_EVERY_MS) return;
  const lock = await redis().set(platformKey('integrity', 'lock'), String(process.pid), 'EX', 3600, 'NX');
  if (!lock) return;
  try {
    const r = await runIntegrityAudit(now);
    logger.info({ tenants: r.tenants, errors: r.errors, warnings: r.warnings }, 'integrity audit finished');
  } finally {
    await redis().del(platformKey('integrity', 'lock'));
  }
}

export function startPlatformJobs(): () => void {
  const tick = () =>
    void beat()
      .then(() => maybeAudit())
      .catch((err: unknown) => logger.error({ err }, 'platform job failed'));
  const timer = setInterval(tick, HEARTBEAT_MS);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}

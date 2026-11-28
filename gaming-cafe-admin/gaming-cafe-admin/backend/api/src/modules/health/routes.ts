import { Router } from 'express';
import { basePrisma } from '../../lib/prisma.js';
import { redis } from '../../lib/redis.js';

/** Connectivity probe (no data read) — shared with System status so feature code never needs the raw client. */
export const pingDatabase = () => basePrisma().$queryRaw`SELECT 1`;

/** Liveness / readiness — platform level, no tenant context, no data exposure. */
export const healthRouter: Router = Router();

healthRouter.get('/live', (_req, res) => {
  res.json({ ok: true, data: { status: 'live' } });
});

healthRouter.get('/ready', async (_req, res) => {
  const checks: Record<string, 'up' | 'down'> = {};
  await Promise.all([
    basePrisma()
      .$queryRaw`SELECT 1`
      .then(() => (checks.database = 'up'))
      .catch(() => (checks.database = 'down')),
    redis()
      .ping()
      .then(() => (checks.redis = 'up'))
      .catch(() => (checks.redis = 'down')),
  ]);
  const ready = Object.values(checks).every((v) => v === 'up');
  res.status(ready ? 200 : 503).json({ ok: ready, data: { status: ready ? 'ready' : 'degraded', checks } });
});

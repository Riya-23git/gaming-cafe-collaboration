import { createServer } from 'node:http';
import { env } from './config/env.js';
import { createApp } from './http/app.js';
import { attachRealtime } from './realtime/server.js';
import { logger } from './lib/logger.js';
import { captureError, flushSentry, initSentry } from './lib/sentry.js';
import { disconnectPrisma } from './lib/prisma.js';
import { disconnectRedis, redisReady } from './lib/redis.js';
import { closeBookingQueue, startBookingWorker } from './modules/booking/jobs.js';
import { startBookingMaintenance } from './modules/booking/maintenance.js';
import { closeMessagingQueues, startMessagingWorkers } from './modules/messaging/delivery.js';
import { startPlatformJobs } from './modules/system/scheduler.js';
import { closeMonitoringQueues } from './modules/system/monitoring.js';

const config = env(); // fail fast on bad configuration
initSentry('api');
const server = createServer(createApp());
// Behind nginx (keepalive 60 s): keep idle sockets open longer than the proxy so it never reuses a closed one;
// bound slow clients (headers 66 s, whole request 120 s).
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 120_000;
const realtime = attachRealtime(server);
const inProcess = config.RUN_WORKERS_IN_PROCESS === 'true';
const stopWorkers = inProcess ? startMessagingWorkers() : null;
const bookingWorker = inProcess ? startBookingWorker() : null;
const stopSweep = inProcess ? startBookingMaintenance() : null;
const stopPlatformJobs = inProcess ? startPlatformJobs() : null;

// Start taking traffic once Redis answers (or after 5 s: the API degrades to the database for caches and fails
// closed only where limits must hold).
await redisReady().catch((err: unknown) => logger.warn({ err }, 'Redis not ready at start; continuing'));
server.listen(config.PORT, () => {
  logger.info({ port: config.PORT, platformDomain: config.PLATFORM_DOMAIN }, 'API listening');
});

let shuttingDown = false;
async function shutdown(signal: string, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close();
  await realtime.close().catch(() => undefined);
  const timer = setTimeout(() => process.exit(1), 10_000);
  timer.unref();
  stopSweep?.();
  stopPlatformJobs?.();
  await Promise.allSettled([stopWorkers?.(), bookingWorker?.close(), closeMessagingQueues(), closeBookingQueue(), closeMonitoringQueues()]);
  await Promise.allSettled([disconnectPrisma(), disconnectRedis(), flushSentry()]);
  process.exit(code);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'unhandled rejection');
  captureError(reason, { kind: 'unhandledRejection' });
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception; exiting');
  captureError(err, { kind: 'uncaughtException' });
  void shutdown('uncaughtException', 1);
});

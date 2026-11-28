/** Standalone background worker process (production). */
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { captureError, flushSentry, initSentry } from './lib/sentry.js';
import { disconnectPrisma } from './lib/prisma.js';
import { disconnectRedis, redisReady } from './lib/redis.js';
import { closeBookingQueue, startBookingWorker } from './modules/booking/jobs.js';
import { startBookingMaintenance } from './modules/booking/maintenance.js';
import { closeMessagingQueues, startMessagingWorkers } from './modules/messaging/delivery.js';
import { registerOperationsHooks } from './modules/ops/index.js';
import { startPlatformJobs } from './modules/system/scheduler.js';

env();
initSentry('worker');
// Jobs write to Redis immediately (heartbeat): wait for the connection, like the API server does.
await redisReady();
registerOperationsHooks();
const stop = startMessagingWorkers();
const bookingWorker = startBookingWorker();
const stopSweep = startBookingMaintenance();
const stopPlatformJobs = startPlatformJobs();
logger.info('workers started: notifications, platform-mail, bookings, booking-maintenance sweep, heartbeat + daily integrity audit');

async function shutdown(signal: string, code = 0) {
  logger.info({ signal }, 'stopping workers');
  stopSweep();
  stopPlatformJobs();
  await Promise.allSettled([stop(), bookingWorker.close()]);
  await Promise.allSettled([closeMessagingQueues(), closeBookingQueue()]);
  await Promise.allSettled([disconnectPrisma(), disconnectRedis(), flushSentry()]);
  process.exit(code);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
// A failure outside a job must be logged, never swallowed; an uncaught exception leaves the process in an unknown
// state, so it exits and the container restarts it (jobs are retried by BullMQ, the sweep is idempotent).
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'unhandled rejection');
  captureError(reason, { kind: 'unhandledRejection' });
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception; exiting');
  captureError(err, { kind: 'uncaughtException' });
  void shutdown('uncaughtException', 1);
});

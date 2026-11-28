import type { Job, Queue, Worker } from 'bullmq';
import { logger } from '../../lib/logger.js';
import { createQueue, createWorker, enqueueTenantJob, tenantProcessor, type TenantJobData } from '../../tenancy/queue.js';
import { loadTenantSnapshot } from '../../tenancy/resolver.js';

/**
 * Booking jobs (BullMQ). The delayed "expire-hold" job is the fast path; the maintenance sweep is the
 * safety net, so losing Redis or a worker never leaves a slot locked (mandatory #10).
 */
export const BOOKINGS_QUEUE = 'bookings';
interface ExpireHoldJob {
  bookingId: string;
}

let q: Queue<TenantJobData<ExpireHoldJob>> | undefined;
const queue = () => (q ??= createQueue<ExpireHoldJob>(BOOKINGS_QUEUE));

export async function scheduleHoldExpiry(bookingId: string, at: Date): Promise<void> {
  try {
    await enqueueTenantJob(queue(), 'expire-hold', { bookingId }, { jobId: `hold-${bookingId}`, delay: Math.max(0, at.getTime() - Date.now()) + 1_000, attempts: 5, removeOnComplete: true, removeOnFail: { age: 86_400 } });
  } catch (err) {
    // Not fatal: the sweep expires it within a minute.
    logger.warn({ bookingId, err: (err as Error).message }, 'could not schedule hold expiry; sweep will handle it');
  }
}

export function startBookingWorker(): Worker {
  const process = tenantProcessor<ExpireHoldJob, string>(loadTenantSnapshot, async (job: Job<TenantJobData<ExpireHoldJob>>) => {
    const { expireHold } = await import('./engine.js');
    return expireHold(job.data.payload.bookingId);
  });
  return createWorker<ExpireHoldJob, string>(BOOKINGS_QUEUE, process, 5);
}

export async function closeBookingQueue(): Promise<void> {
  await q?.close();
  q = undefined;
}

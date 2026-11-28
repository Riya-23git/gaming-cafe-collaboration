import { Queue, Worker, type Job, type JobsOptions, type Processor } from 'bullmq';
import { createBullConnection } from '../lib/redis.js';
import { requireTenantId, runAsTenant, type TenantSnapshot } from './context.js';

/** Every tenant job carries the tenant id, stamped from context at enqueue time. */
export interface TenantJobData<T> {
  tenantId: string;
  payload: T;
}

export async function enqueueTenantJob<T>(queue: Queue<TenantJobData<T>>, name: string, payload: T, opts?: JobsOptions) {
  const tenantId = requireTenantId();
  // Prefix custom job ids with the tenant so dedup keys can never collide across tenants.
  const jobOpts: JobsOptions = { attempts: 5, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: 1000, removeOnFail: false, ...opts };
  if (opts?.jobId) jobOpts.jobId = `${tenantId}__${opts.jobId}`;
  return queue.add(name as never, { tenantId, payload } as never, jobOpts);
}

/**
 * Wraps a processor so it runs inside the job's tenant context. The tenant is re-resolved from the DB
 * (via `loadTenant`) so suspended tenants' jobs are not executed with stale permissions.
 */
export function tenantProcessor<T, R>(
  loadTenant: (tenantId: string) => Promise<TenantSnapshot | null>,
  processor: (job: Job<TenantJobData<T>>) => Promise<R>,
): Processor<TenantJobData<T>, R | undefined> {
  return async (job) => {
    const tenant = await loadTenant(job.data.tenantId);
    if (!tenant) throw new Error(`Tenant ${job.data.tenantId} not found for job ${job.id}`);
    if (tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') return undefined;
    return runAsTenant(tenant, () => processor(job), `job-${job.queueName}-${job.id ?? 'unknown'}`);
  };
}

export function createQueue<T>(name: string): Queue<TenantJobData<T>> {
  return new Queue<TenantJobData<T>>(name, { connection: createBullConnection() });
}

export function createWorker<T, R>(name: string, processor: Processor<TenantJobData<T>, R | undefined>, concurrency = 5) {
  return new Worker<TenantJobData<T>, R | undefined>(name, processor, { connection: createBullConnection(), concurrency });
}

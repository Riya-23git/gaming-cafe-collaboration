import { Redis } from 'ioredis';
import { env } from '../config/env.js';

let client: Redis | undefined;

export function redis(): Redis {
  client ??= new Redis(env().REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    lazyConnect: false,
  });
  return client;
}

/** BullMQ requires maxRetriesPerRequest: null on its own connections. */
export function createBullConnection(): Redis {
  return new Redis(env().REDIS_URL, { maxRetriesPerRequest: null });
}

export async function disconnectRedis(): Promise<void> {
  if (client) {
    await client.quit().catch(() => client?.disconnect());
    client = undefined;
  }
}

/** Resolves once the shared client is connected (used at startup and by tests). */
export async function redisReady(timeoutMs = 5_000): Promise<Redis> {
  const c = redis();
  if (c.status === 'ready') return c;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Redis connection timeout')), timeoutMs);
    c.once('ready', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  return c;
}

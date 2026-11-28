import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../generated/prisma/client.js';
import { env } from '../config/env.js';

export type BasePrismaClient = PrismaClient;

function poolConfigFromUrl(url: string, connectionLimit: number) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
    connectionLimit,
    // All DATETIMEs are UTC; never let the server/session timezone shift them.
    timezone: 'Z',
    charset: 'utf8mb4',
  };
}

let base: PrismaClient | undefined;

/**
 * The raw, UNSCOPED client. Do not import this in feature code — use `tenantDb()` for tenant data
 * or `platformDb()` for super-admin operations. Only tenancy internals and migrations/seeds use it.
 */
export function basePrisma(): PrismaClient {
  base ??= new PrismaClient({
    adapter: new PrismaMariaDb(poolConfigFromUrl(env().DATABASE_URL, env().DATABASE_POOL_SIZE)),
  });
  return base;
}

export async function disconnectPrisma(): Promise<void> {
  if (base) {
    await base.$disconnect();
    base = undefined;
  }
}

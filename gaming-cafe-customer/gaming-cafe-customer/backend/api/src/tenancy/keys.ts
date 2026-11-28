import { requireTenantId } from './context.js';

/**
 * Tenant-aware naming for Redis keys, queue jobs, Socket.IO rooms and object storage.
 * The tenant id always comes from the async context — never from a parameter a caller could forge.
 * Redis keys use a {hash-tag} so a tenant's keys co-locate if Redis Cluster is introduced.
 */
const SAFE_PART = /^[A-Za-z0-9_.:+-]{1,128}$/;

function safe(part: string): string {
  if (!SAFE_PART.test(part)) throw new RangeError(`Unsafe key part: ${part}`);
  return part;
}

export function tenantKey(...parts: string[]): string {
  return [`t:{${requireTenantId()}}`, ...parts.map(safe)].join(':');
}

export function platformKey(...parts: string[]): string {
  return ['p', ...parts.map(safe)].join(':');
}

/** Socket.IO room names are computed server-side only; clients never send room names. */
export const rooms = {
  tenant: () => `tenant:${requireTenantId()}`,
  branch: (branchId: string) => `tenant:${requireTenantId()}:branch:${safe(branchId)}`,
  staff: () => `tenant:${requireTenantId()}:staff`,
  kitchen: (branchId: string) => `tenant:${requireTenantId()}:kitchen:${safe(branchId)}`,
  user: (userId: string) => `tenant:${requireTenantId()}:user:${safe(userId)}`,
};

/** Object storage keys: tenants/{tenantId}/{purpose}/{yyyy}/{mm}/{random}.{ext} */
export function tenantStorageKey(purpose: string, randomId: string, extension: string, now = new Date()): string {
  const ext = extension.toLowerCase().replace(/^\./, '');
  if (!/^(jpg|jpeg|png|webp|avif|gif|pdf|mp4|webm)$/.test(ext)) throw new RangeError('Unsupported file extension');
  const yyyy = now.getUTCFullYear().toString();
  const mm = (now.getUTCMonth() + 1).toString().padStart(2, '0');
  return ['tenants', requireTenantId(), safe(purpose), yyyy, mm, `${safe(randomId)}.${ext}`].join('/');
}

export function assertStorageKeyOwned(storageKey: string): void {
  if (!storageKey.startsWith(`tenants/${requireTenantId()}/`) || storageKey.includes('..')) {
    throw new RangeError('Storage key does not belong to the current tenant');
  }
}

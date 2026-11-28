import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';

type Provider = 'WHATSAPP_CLOUD' | 'RAZORPAY' | 'SMTP' | 'RESEND';

export interface LoadedIntegration<P, S> {
  status: 'NOT_CONFIGURED' | 'ACTIVE' | 'INVALID' | 'DISABLED';
  publicConfig: P;
  secrets: S | null;
}

/** Load a tenant integration and decrypt its secrets (server-side only — never serialise `secrets`). */
export async function loadIntegration<P extends object, S extends object>(provider: Provider): Promise<LoadedIntegration<P, S> | null> {
  const row = await tenantDb().tenantIntegration.findFirst({ where: { provider } });
  if (!row) return null;
  return {
    status: row.status,
    publicConfig: row.publicConfig as P,
    secrets: row.secretsEnc ? (JSON.parse(decryptSecret(row.secretsEnc, requireTenantId())) as S) : null,
  };
}

/** Upsert; secret fields that are omitted keep their stored value. */
export async function saveIntegration(provider: Provider, publicConfig: object, newSecrets: Record<string, string | undefined>) {
  const tenantId = requireTenantId();
  const existing = await loadIntegration<object, Record<string, string>>(provider);
  const merged: Record<string, string> = { ...(existing?.secrets ?? {}) };
  for (const [k, v] of Object.entries(newSecrets)) if (v) merged[k] = v;
  const secretsEnc = Object.keys(merged).length ? encryptSecret(JSON.stringify(merged), tenantId) : null;
  const db = tenantDb();
  const row = await db.tenantIntegration.findFirst({ where: { provider }, select: { id: true } });
  if (row) {
    return db.tenantIntegration.update({ where: { id: row.id }, data: { publicConfig, secretsEnc, status: 'NOT_CONFIGURED', lastVerifiedAt: null } });
  }
  return db.tenantIntegration.create({ data: { tenantId, provider, publicConfig, secretsEnc } });
}

export function maskSecret(value: string | undefined): string | null {
  if (!value) return null;
  return value.length <= 8 ? '••••' : `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

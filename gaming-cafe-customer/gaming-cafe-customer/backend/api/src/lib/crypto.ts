import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * AES-256-GCM envelope for tenant secrets. Format: v1.<iv>.<tag>.<ciphertext> (base64url).
 * The tenant id is bound as additional authenticated data, so a ciphertext copied into another
 * tenant's row fails to decrypt instead of silently leaking credentials across tenants.
 */
const VERSION = 'v1';

function key(): Buffer {
  return Buffer.from(env().APP_ENCRYPTION_KEY, 'base64');
}

export function encryptSecret(plaintext: string, tenantId: string): string {
  return encryptScoped(plaintext, `tenant:${tenantId}`);
}

export function decryptSecret(envelope: string, tenantId: string): string {
  return decryptScoped(envelope, `tenant:${tenantId}`);
}

/** Same envelope bound to an arbitrary scope, e.g. `platform-admin:{id}` for TOTP secrets. */
export function encryptScoped(plaintext: string, scope: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(scope));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.');
}

export function decryptScoped(envelope: string, scope: string): string {
  const [version, ivB64, tagB64, dataB64] = envelope.split('.');
  if (version !== VERSION || !ivB64 || !tagB64 || dataB64 === undefined) throw new Error('Unsupported secret envelope');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB64, 'base64url'));
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
}

/** HMAC-SHA256 with the server pepper — used for OTP and token hashes. */
export function pepperedHash(value: string): string {
  return createHmac('sha256', env().HASH_PEPPER).update(value).digest('hex');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Cryptographically secure numeric code (OTP). */
export function secureNumericCode(digits = 6): string {
  return randomInt(0, 10 ** digits).toString().padStart(digits, '0');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

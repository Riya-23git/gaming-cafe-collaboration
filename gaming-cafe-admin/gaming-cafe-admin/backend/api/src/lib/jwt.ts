import { jwtVerify, SignJWT, errors as joseErrors } from 'jose';
import type { AccessTokenType, StaffRole } from '@gcs/types';
import { env } from '../config/env.js';
import { AppError } from './errors.js';

/**
 * Short-lived access tokens (HS256). Claims:
 *   sub  user id (customer/staff) or admin id (platform)
 *   tid  tenant id (absent for platform tokens) — must equal the Host tenant
 *   sid  session id — checked against the DB on every request (instant revocation)
 *   typ  customer | staff | platform | mfa
 */
const ISSUER = 'gcs-api';

export interface AccessClaims {
  sub: string;
  sid: string;
  typ: AccessTokenType;
  tid?: string;
  role?: StaffRole;
  stf?: string;
}

export interface MfaClaims {
  sub: string;
  typ: 'mfa';
  scope: 'platform' | 'staff';
  tid?: string;
  stf?: string;
  enroll: boolean;
}

const key = () => new TextEncoder().encode(env().JWT_ACCESS_SECRET);

export async function signAccessToken(claims: AccessClaims): Promise<{ token: string; expiresAt: Date }> {
  const ttl = env().ACCESS_TOKEN_TTL_SECONDS;
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const { sub, ...rest } = claims;
  const token = await new SignJWT({ ...rest })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(claims.typ)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(key());
  return { token, expiresAt };
}

export async function verifyAccessToken(token: string, expected: AccessTokenType): Promise<AccessClaims> {
  try {
    const { payload } = await jwtVerify(token, key(), { issuer: ISSUER, audience: expected, algorithms: ['HS256'] });
    if (payload.typ !== expected || typeof payload.sub !== 'string' || typeof payload.sid !== 'string') throw new Error('bad claims');
    return payload as unknown as AccessClaims;
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) throw new AppError('UNAUTHENTICATED', 'Session expired');
    throw new AppError('UNAUTHENTICATED', 'Invalid access token');
  }
}

/** 5-minute token proving the first factor passed; only usable on the MFA endpoint. */
export async function signMfaToken(claims: Omit<MfaClaims, 'typ'>): Promise<string> {
  const { sub, ...rest } = claims;
  return new SignJWT({ ...rest, typ: 'mfa' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience('mfa')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key());
}

export async function verifyMfaToken(token: string, scope: MfaClaims['scope']): Promise<MfaClaims> {
  try {
    const { payload } = await jwtVerify(token, key(), { issuer: ISSUER, audience: 'mfa', algorithms: ['HS256'] });
    if (payload.typ !== 'mfa' || payload.scope !== scope || typeof payload.sub !== 'string') throw new Error('bad');
    return payload as unknown as MfaClaims;
  } catch {
    throw new AppError('UNAUTHENTICATED', 'Verification step expired. Please sign in again.');
  }
}

import type { CookieOptions, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from './errors.js';
import { randomToken, safeEqualHex } from './crypto.js';

/**
 * Refresh tokens live in HttpOnly, SameSite=Strict cookies scoped to their auth path, so customer,
 * staff and platform sessions on the same host never see each other's cookie.
 * CSRF: double-submit token (readable cookie + X-CSRF-Token header) and an Origin check on every
 * cookie-authenticated endpoint (refresh, logout).
 */
export type CookieScope = 'customer' | 'staff' | 'platform';

const COOKIE: Record<CookieScope, { name: string; path: string }> = {
  customer: { name: 'gcs_rt_c', path: '/api/v1/auth' },
  staff: { name: 'gcs_rt_s', path: '/api/v1/admin/auth' },
  platform: { name: 'gcs_rt_p', path: '/api/v1/platform/auth' },
};
export const CSRF_COOKIE = 'gcs_csrf';
export const CSRF_HEADER = 'x-csrf-token';

function secure(): boolean {
  const flag = env().COOKIE_SECURE;
  if (flag) return flag === 'true';
  return env().NODE_ENV === 'production';
}

export function setRefreshCookie(res: Response, scope: CookieScope, token: string, expiresAt: Date): void {
  const base: CookieOptions = { httpOnly: true, secure: secure(), sameSite: 'strict', path: COOKIE[scope].path, expires: expiresAt };
  res.cookie(COOKIE[scope].name, token, base);
  // CSRF token readable by our own JS only (same-origin); not HttpOnly by design.
  res.cookie(CSRF_COOKIE, randomToken(24), { httpOnly: false, secure: secure(), sameSite: 'strict', path: '/', expires: expiresAt });
}

export function clearRefreshCookie(res: Response, scope: CookieScope): void {
  res.clearCookie(COOKIE[scope].name, { path: COOKIE[scope].path, httpOnly: true, secure: secure(), sameSite: 'strict' });
}

export function readRefreshCookie(req: Request, scope: CookieScope): string | undefined {
  const v = (req.cookies as Record<string, string> | undefined)?.[COOKIE[scope].name];
  return typeof v === 'string' && v.length >= 20 && v.length <= 200 ? v : undefined;
}

export function assertCsrf(req: Request): void {
  const cookie = (req.cookies as Record<string, string> | undefined)?.[CSRF_COOKIE];
  const header = req.get(CSRF_HEADER);
  if (!cookie || !header || cookie.length !== header.length || !safeEqualHex(Buffer.from(cookie).toString('hex'), Buffer.from(header).toString('hex'))) {
    throw new AppError('CSRF_FAILED', 'Security check failed. Please reload the page.');
  }
  const origin = req.get('origin');
  if (origin) {
    let originHost: string;
    try {
      originHost = new URL(origin).hostname.toLowerCase();
    } catch {
      throw new AppError('CSRF_FAILED', 'Invalid origin');
    }
    // Compare hostnames only: the proxy forwards Host without the port, browsers include non-default ports in Origin.
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (originHost !== host) throw new AppError('CSRF_FAILED', 'Cross-origin request rejected');
  }
}

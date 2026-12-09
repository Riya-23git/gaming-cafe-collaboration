import type { Express } from 'express';
import request from 'supertest';
import { basePrisma } from '../../src/lib/prisma.js';
import { hashPassword } from '../../src/lib/password.js';
import { currentStep, totpAt } from '../../src/lib/totp.js';
import { readDevOutbox } from '../../src/modules/messaging/providers.js';

/** Waits for the delivery worker to drop a message for `to` into the dev outbox and returns the 6-digit code. */
export async function waitForCode(to: string, after: number, timeoutMs = 8000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msg = (await readDevOutbox()).find((m) => m.to === to && Date.parse(m.at) >= after - 5);
    const code = msg?.text.match(/\b(\d{6})\b/)?.[1];
    if (code) return code;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`No code delivered to ${to}`);
}

export async function noMessageFor(to: string, after: number, waitMs = 1200): Promise<boolean> {
  await new Promise((r) => setTimeout(r, waitMs));
  return !(await readDevOutbox()).some((m) => m.to === to && Date.parse(m.at) >= after - 5);
}

export function cookiesFrom(res: request.Response): Record<string, string> {
  const raw = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
  return Object.fromEntries(raw.map((c) => c.split(';')[0]!.split('=')).map(([k, ...v]) => [k!, v.join('=')]));
}

export const cookieHeader = (c: Record<string, string>) => Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; ');

export const STAFF_TEST_PASSWORD = 'Test-password-123';

/**
 * Staff sign-in for tests. The admin panel signs staff in with username + password only (WhatsApp OTP for staff is
 * switched off), so the staff member with this phone at this host's cafe gets a username (s + digits) and the test
 * password, then signs in through /password/login.
 */
export async function staffPasswordLogin(app: Express, host: string, phone: string) {
  const db = basePrisma();
  const domain = await db.tenantDomain.findFirstOrThrow({ where: { hostname: host } });
  const staff = await db.staff.findFirstOrThrow({ where: { tenantId: domain.tenantId, user: { phone } } });
  const username = `s${phone.replace(/\D/g, '')}`;
  if (!staff.passwordHash || staff.username !== username) {
    await db.staff.update({ where: { id: staff.id }, data: { username, passwordHash: await hashPassword(STAFF_TEST_PASSWORD), passwordChangedAt: new Date() } });
  }
  const res = await request(app).post('/api/v1/admin/auth/password/login').set('Host', host).send({ username, password: STAFF_TEST_PASSWORD });
  return { res, cookies: cookiesFrom(res), requestId: '' };
}

/** Customer WhatsApp OTP login; staff (admin base) sign in with username + password (see staffPasswordLogin). */
export async function otpLogin(app: Express, host: string, phone: string, base: '/api/v1/auth' | '/api/v1/admin/auth') {
  if (base === '/api/v1/admin/auth') return staffPasswordLogin(app, host, phone);
  const t0 = Date.now();
  const req = await request(app).post(`${base}/otp/request`).set('Host', host).send({ phone }).expect(202);
  const code = await waitForCode(phone, t0);
  const res = await request(app).post(`${base}/otp/verify`).set('Host', host).send({ requestId: req.body.data.requestId, phone, code });
  return { res, cookies: cookiesFrom(res), requestId: req.body.data.requestId as string };
}

/** Current TOTP code for a secret; avoids reusing a step already consumed. */
export function totpNow(secret: string, offsetSteps = 0): string {
  return totpAt(secret, currentStep() + offsetSteps);
}

export async function addStaff(tenantId: string, phone: string, role: 'OWNER' | 'MANAGER' | 'STAFF' | 'RECEPTIONIST' | 'GAMING_STAFF') {
  const db = basePrisma();
  const user = await db.user.create({ data: { tenantId, phone, referralCode: `S${Math.random().toString(36).slice(2, 9)}`.toUpperCase() } });
  const staff = await db.staff.create({ data: { tenantId, userId: user.id, role, permissions: {} } });
  return { userId: user.id, staffId: staff.id };
}

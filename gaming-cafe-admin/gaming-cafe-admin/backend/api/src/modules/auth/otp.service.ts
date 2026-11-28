import { randomBytes } from 'node:crypto';
import type { OtpRequestResult } from '@gcs/types';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { pepperedHash, safeEqualHex, secureNumericCode } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantKey } from '../../tenancy/keys.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { enqueueOtpDelivery, otpChannelAvailable } from '../messaging/delivery.js';

/**
 * Tenant OTP lifecycle (customers, staff, email verification).
 *  - CSPRNG 6-digit code; only HMAC(pepper, id:code) is stored; never logged.
 *  - 5-minute expiry, 5 attempts per code, 30-second resend cooldown.
 *  - Per-phone (5/h) and per-IP (20/h) request limits, fail-closed if Redis is down.
 *  - 10 failed verifications per phone per hour → 30-minute lockout (users.locked_until + Redis).
 *  - Requesting a new code invalidates older unconsumed codes.
 */
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_RESEND_COOLDOWN_MS = 30_000;
const MAX_REQUESTS_PER_PHONE_HOUR = 5;
const MAX_FAILURES_PER_HOUR = 10;
const LOCK_MINUTES = 30;

export type OtpPurpose = 'LOGIN' | 'RECOVERY' | 'STAFF_LOGIN' | 'EMAIL_VERIFY';

function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)} ${phone.slice(3, 5)}•••••${phone.slice(-3)}`;
}
function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 2)}•••@${domain}`;
}

async function hit(key: string, windowSec: number): Promise<number> {
  try {
    const res = (await redis().multi().incr(key).expire(key, windowSec, 'NX').exec()) as [[null, number], unknown];
    return res[0][1];
  } catch (err) {
    logger.error({ err }, 'OTP limiter unavailable — failing closed');
    throw new AppError('SERVICE_UNAVAILABLE', 'Verification is temporarily unavailable. Please try again shortly.');
  }
}

export async function assertNotLocked(phone: string): Promise<void> {
  const locked = await redis()
    .exists(tenantKey('otp-lock', phone))
    .catch(() => 0);
  const user = await tenantDb().user.findFirst({ where: { phone }, select: { lockedUntil: true } });
  if (locked || (user?.lockedUntil && user.lockedUntil > new Date())) {
    throw new AppError('ACCOUNT_LOCKED', `Too many incorrect codes. Try again in ${LOCK_MINUTES} minutes.`);
  }
}

export interface RequestOtpInput {
  phone: string;
  purpose: OtpPurpose;
  channel: 'WHATSAPP' | 'EMAIL';
  ip: string | undefined;
  locale: string;
  /** Explicit destination for EMAIL channel (email verification). Recovery uses the verified email on file. */
  email?: string;
  /** When false the row is created (uniform response, no enumeration) but nothing is sent. */
  deliver?: boolean;
}

export async function requestOtp(input: RequestOtpInput): Promise<OtpRequestResult> {
  const db = tenantDb();
  const tenantId = requireTenantId();
  await assertNotLocked(input.phone);

  // Resend cooldown first: a tap during the cooldown is refused without using up the hourly allowance.
  const latest = await db.otpRequest.findFirst({ where: { phone: input.phone, purpose: input.purpose }, orderBy: { createdAt: 'desc' } });
  if (latest && Date.now() - latest.lastSentAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - latest.lastSentAt.getTime())) / 1000);
    throw new AppError('RATE_LIMITED', `Please wait ${wait}s before requesting another code.`, { retryAfterSeconds: wait });
  }

  if ((await hit(tenantKey('otp-req-phone', input.phone), 3600)) > MAX_REQUESTS_PER_PHONE_HOUR) {
    throw new AppError('RATE_LIMITED', 'Too many codes requested for this number. Try again later.');
  }
  if (input.ip && (await hit(tenantKey('otp-req-ip', input.ip), 3600)) > env().OTP_MAX_PER_IP_HOUR) {
    throw new AppError('RATE_LIMITED', 'Too many requests from your network. Try again later.');
  }

  let destination: string = input.phone;
  if (input.channel === 'EMAIL') {
    if (input.email) destination = input.email;
    else {
      const user = await db.user.findFirst({ where: { phone: input.phone }, select: { email: true, emailVerifiedAt: true } });
      if (!user?.email || !user.emailVerifiedAt) {
        throw new AppError('RECOVERY_UNAVAILABLE', 'No verified email is linked to this number. Please contact the cafe.');
      }
      destination = user.email;
    }
  }

  const deliver = input.deliver !== false;
  if (deliver && !(await otpChannelAvailable(input.channel))) {
    throw new AppError('OTP_DELIVERY_UNAVAILABLE', input.channel === 'WHATSAPP' ? 'WhatsApp verification is not available right now. Use email if you have one linked.' : 'Email verification is not available right now.');
  }

  // Invalidate older live codes for this phone + purpose.
  await db.otpRequest.updateMany({ where: { phone: input.phone, purpose: input.purpose, consumedAt: null, expiresAt: { gt: new Date() } }, data: { expiresAt: new Date() } });

  const id = `otp${randomBytes(12).toString('hex')}`.slice(0, 27);
  const code = secureNumericCode(6);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  await db.otpRequest.create({
    data: {
      id,
      tenantId,
      phone: input.phone,
      purpose: input.purpose,
      channel: input.channel,
      destination: input.channel === 'EMAIL' ? destination : null,
      codeHash: pepperedHash(`${id}:${code}`),
      expiresAt,
      ip: input.ip ?? null,
      deliveryStatus: deliver ? 'QUEUED' : 'SUPPRESSED',
    },
  });

  if (deliver) {
    try {
      await enqueueOtpDelivery({ otpRequestId: id, sendCount: 1, channel: input.channel, recipient: destination, code, locale: input.locale });
    } catch (err) {
      logger.error({ err, otpRequestId: id }, 'could not enqueue OTP delivery');
      await db.otpRequest.update({ where: { id }, data: { expiresAt: new Date(), deliveryStatus: 'FAILED' } });
      throw new AppError('SERVICE_UNAVAILABLE', 'Could not send the code right now. Please try again.');
    }
  }

  return {
    requestId: id,
    channel: input.channel,
    destinationHint: input.channel === 'EMAIL' ? maskEmail(destination) : maskPhone(input.phone),
    expiresAt: expiresAt.toISOString(),
    resendAvailableAt: new Date(Date.now() + OTP_RESEND_COOLDOWN_MS).toISOString(),
  };
}

async function recordFailure(phone: string): Promise<void> {
  try {
    const failures = await hit(tenantKey('otp-fail', phone), 3600);
    if (failures >= MAX_FAILURES_PER_HOUR) {
      await redis().set(tenantKey('otp-lock', phone), '1', 'EX', LOCK_MINUTES * 60);
      await tenantDb().user.updateMany({ where: { phone }, data: { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } });
    }
  } catch {
    /* limiter failure already handled in hit() */
  }
}

/** Verify and consume a code. Throws on any failure; returns the consumed request on success. */
export async function verifyOtp(input: { requestId: string; phone: string; code: string; purpose: OtpPurpose | OtpPurpose[] }) {
  const db = tenantDb();
  await assertNotLocked(input.phone);
  const purposes = Array.isArray(input.purpose) ? input.purpose : [input.purpose];
  const otp = await db.otpRequest.findFirst({ where: { id: input.requestId, phone: input.phone, purpose: { in: purposes } } });
  if (!otp || otp.consumedAt) throw new AppError('OTP_INVALID', 'Invalid or already used code. Request a new one.');
  if (otp.expiresAt < new Date()) throw new AppError('OTP_EXPIRED', 'This code has expired. Request a new one.');

  // Atomically claim an attempt (prevents parallel brute force beyond maxAttempts).
  const claimed = await db.otpRequest.updateMany({
    where: { id: otp.id, consumedAt: null, attempts: { lt: otp.maxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count === 0) throw new AppError('OTP_EXPIRED', 'Too many attempts. Request a new code.');

  if (!safeEqualHex(pepperedHash(`${otp.id}:${input.code}`), otp.codeHash)) {
    await recordFailure(input.phone);
    const remaining = Math.max(0, otp.maxAttempts - otp.attempts - 1);
    throw new AppError('OTP_INVALID', remaining > 0 ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.` : 'Incorrect code. Request a new one.', { remainingAttempts: remaining });
  }

  const consumed = await db.otpRequest.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (consumed.count !== 1) throw new AppError('OTP_INVALID', 'Code already used.');
  await redis()
    .del(tenantKey('otp-fail', input.phone))
    .catch(() => undefined);
  return otp;
}

export async function otpDeliveryStatus(requestId: string, phone: string) {
  const otp = await tenantDb().otpRequest.findFirst({ where: { id: requestId, phone }, select: { deliveryStatus: true, channel: true, expiresAt: true } });
  if (!otp) throw new AppError('NOT_FOUND', 'Request not found');
  const status = otp.deliveryStatus === 'SUPPRESSED' ? 'SENT' : otp.deliveryStatus; // do not reveal suppression
  return { status: status ?? 'QUEUED', channel: otp.channel, expiresAt: otp.expiresAt.toISOString() };
}

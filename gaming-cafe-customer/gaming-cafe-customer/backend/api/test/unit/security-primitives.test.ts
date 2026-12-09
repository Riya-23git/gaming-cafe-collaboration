import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, pepperedHash, secureNumericCode } from '../../src/lib/crypto.js';
import { REDACT_PATHS } from '../../src/lib/logger.js';
import { runAsTenant, type TenantSnapshot } from '../../src/tenancy/context.js';
import { assertStorageKeyOwned, rooms, tenantKey, tenantStorageKey } from '../../src/tenancy/keys.js';

const snap = (id: string): TenantSnapshot => ({
  id, slug: id, name: id, status: 'ACTIVE', timezone: 'Asia/Kolkata', currency: 'INR', defaultLocale: 'en', supportedLocales: ['en'], planId: null, trialEndsAt: null, suspendedForBilling: false, plan: null,
  booking: { slotIncrementMinutes: 30, holdMinutes: 10, minBookingMinutes: 60, maxBookingMinutes: 480, maxAdvanceDays: 30, advancePaymentPercent: 100, cancellationCutoffMinutes: 120, cancellationRefundPercent: 100, graceMinutes: 15, allowExtensions: true, maxExtensionMinutes: 120 },
  loyalty: { pointsPer100: 5, pointValue: "1.00" },
  operations: { gstin: null, legalName: null, gamingGstRatePercent: '18.00', gamingSacCode: '999649', foodSacCode: '996331', allowSessionPause: false, maxPauseMinutes: 30, overtimeGraceMinutes: 5, autoNoShow: false, staffDiscountLimitPercent: 10, attendanceGraceMinutes: 10 },
  growth: { referrerPoints: 100, refereePoints: 50, birthdayOfferPercent: 0, birthdayOfferValidDays: 7 },
});

describe('AES-256-GCM tenant secrets', () => {
  it('round-trips and is bound to the owning tenant', () => {
    const enc = encryptSecret('{"keySecret":"rzp_secret"}', 'tenant_a');
    expect(enc.startsWith('v1.')).toBe(true);
    expect(enc).not.toContain('rzp_secret');
    expect(decryptSecret(enc, 'tenant_a')).toBe('{"keySecret":"rzp_secret"}');
    expect(() => decryptSecret(enc, 'tenant_b')).toThrow();
  });

  it('detects tampering', () => {
    const enc = encryptSecret('secret', 't');
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), 't')).toThrow();
  });
});

describe('hashing & OTP generation', () => {
  it('produces 6-digit codes and stable peppered hashes', () => {
    for (let i = 0; i < 50; i++) expect(secureNumericCode()).toMatch(/^\d{6}$/);
    expect(pepperedHash('123456')).toHaveLength(64);
    expect(pepperedHash('123456')).toBe(pepperedHash('123456'));
    expect(pepperedHash('123456')).not.toBe(pepperedHash('123457'));
  });
});

describe('log redaction', () => {
  it('never writes OTPs, tokens or secrets', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _e, cb) { out += chunk.toString(); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, sink);
    log.info({ body: { otp: '482913', refreshToken: 'rt_abc', keySecret: 'rzp_live_x', phone: '+919876543210' } }, 'x');
    expect(out).not.toContain('482913');
    expect(out).not.toContain('rt_abc');
    expect(out).not.toContain('rzp_live_x');
    expect(out).toContain('+919876543210');
  });
});

describe('tenant-aware keys, rooms and storage paths', () => {
  it('derive the tenant from context only', () => {
    expect(() => tenantKey('x')).toThrow(/Tenant context/);
    runAsTenant(snap('tenant_a'), () => {
      expect(tenantKey('rl', 'otp', '+919876543210')).toBe('t:{tenant_a}:rl:otp:+919876543210');
      expect(rooms.branch('br1')).toBe('tenant:tenant_a:branch:br1');
      const key = tenantStorageKey('stations', 'abc123', 'webp', new Date('2026-11-14T00:00:00Z'));
      expect(key).toBe('tenants/tenant_a/stations/2026/11/abc123.webp');
      expect(() => assertStorageKeyOwned(key)).not.toThrow();
      expect(() => assertStorageKeyOwned('tenants/tenant_b/stations/2026/11/x.webp')).toThrow();
      expect(() => assertStorageKeyOwned('tenants/tenant_a/../tenant_b/x.webp')).toThrow();
      expect(() => tenantKey('a b')).toThrow();
      expect(() => tenantStorageKey('stations', 'x', 'exe')).toThrow();
    });
  });
});

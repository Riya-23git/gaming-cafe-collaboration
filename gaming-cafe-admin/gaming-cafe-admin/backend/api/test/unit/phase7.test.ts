import { describe, expect, it } from 'vitest';
import { campaignSchema, domainAddSchema, planSchema, reportQuerySchema, waitlistJoinSchema } from '@gcs/validation';
import { loadEnv } from '../../src/config/env.js';
import { csvCell, csvTable } from '../../src/modules/growth/csv.js';
import { verificationName, verificationValue } from '../../src/modules/platform/domains.js';

const baseEnv = {
  PLATFORM_DOMAIN: 'yourplatform.test',
  DATABASE_URL: 'mysql://u:p@127.0.0.1:3306/db',
  REDIS_URL: 'redis://127.0.0.1:6379/0',
  APP_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  HASH_PEPPER: 'test-pepper-test-pepper-test-pepper-0123',
  JWT_ACCESS_SECRET: 'test-jwt-secret-test-jwt-secret-0123456789',
};

describe('exports', () => {
  it('quotes cells and neutralises spreadsheet formulas but not numbers', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('-120.50')).toBe('"-120.50"');
    expect(csvCell(null)).toBe('""');
    expect(csvTable(['a'], [[1]]).startsWith('﻿"a"\r\n"1"')).toBe(true);
  });
});

describe('environment', () => {
  it('treats empty optional variables (docker compose ${VAR:-}) as unset', () => {
    const e = loadEnv({ ...baseEnv, S3_ENDPOINT: '', TLS_ASK_TOKEN: '', PLATFORM_RAZORPAY_KEY_ID: '' } as NodeJS.ProcessEnv);
    expect(e.S3_ENDPOINT).toBeUndefined();
    expect(e.TLS_ASK_TOKEN).toBeUndefined();
    expect(e.BILLING_GRACE_DAYS).toBe(7);
  });
  it('still rejects a too-short TLS ask token', () => {
    expect(() => loadEnv({ ...baseEnv, TLS_ASK_TOKEN: 'short' } as NodeJS.ProcessEnv)).toThrow(/TLS_ASK_TOKEN/);
  });
});

describe('phase 7 validation', () => {
  it('domains: lowercases, rejects junk and IPs', () => {
    expect(domainAddSchema.parse({ hostname: ' WWW.MyCafe.in ' }).hostname).toBe('www.mycafe.in');
    for (const bad of ['localhost', 'http://x.in', '1.2.3.4', 'a..b.in', '-x.in']) expect(domainAddSchema.safeParse({ hostname: bad }).success).toBe(false);
    expect(verificationName('www.mycafe.in')).toBe('_gcs-verify.www.mycafe.in');
    expect(verificationValue('abc')).toBe('gcs-verify=abc');
  });
  it('reports: end before start is rejected; defaults compare with the previous period', () => {
    expect(reportQuerySchema.safeParse({ from: '2026-11-10', to: '2026-11-01' }).success).toBe(false);
    expect(reportQuerySchema.parse({ from: '2026-11-01', to: '2026-11-10' })).toMatchObject({ compare: 'previous', groupBy: 'day', format: 'json' });
  });
  it('campaigns: time-based segments need a number of days; at most 5 values', () => {
    expect(campaignSchema.safeParse({ name: 'Win back', templateKey: 'offer', segment: 'INACTIVE' }).success).toBe(false);
    expect(campaignSchema.safeParse({ name: 'Win back', templateKey: 'offer', segment: 'INACTIVE', segmentDays: 30 }).success).toBe(true);
    expect(campaignSchema.safeParse({ name: 'Too many', templateKey: 'offer', segment: 'ALL_CONSENTED', params: ['1', '2', '3', '4', '5', '6'] }).success).toBe(false);
  });
  it('waitlist needs a station or a console type', () => {
    expect(waitlistJoinSchema.safeParse({ date: '2026-11-20', startMinute: 600, durationMinutes: 60 }).success).toBe(false);
    expect(waitlistJoinSchema.safeParse({ date: '2026-11-20', startMinute: 600, durationMinutes: 60, consoleType: 'PS5' }).success).toBe(true);
  });
  it('plans: Razorpay plan ids are validated; blank means none', () => {
    const base = { code: 'PRO', name: 'Pro', monthlyPrice: '999.00', annualPrice: '9999.00', trialDays: 14, maxBranches: 1, maxStations: 5, maxStaff: 3, maxCustomers: 100, storageLimitMb: 100, features: {} };
    expect(planSchema.parse({ ...base, razorpayPlanIdMonthly: '' }).razorpayPlanIdMonthly).toBeNull();
    expect(planSchema.safeParse({ ...base, razorpayPlanIdMonthly: 'nope' }).success).toBe(false);
    expect(planSchema.parse({ ...base, razorpayPlanIdMonthly: 'plan_Abc12345' }).razorpayPlanIdMonthly).toBe('plan_Abc12345');
  });
});

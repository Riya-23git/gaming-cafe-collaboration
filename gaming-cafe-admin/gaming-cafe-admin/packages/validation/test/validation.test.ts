import { describe, expect, it } from 'vitest';
import { bookingRulesSchema, createTenantSchema, indianMobile, money, slug } from '../src/index.js';

describe('validation', () => {
  it('normalises Indian mobile numbers to E.164', () => {
    expect(indianMobile.parse('98765 43210')).toBe('+919876543210');
    expect(indianMobile.parse('09876543210')).toBe('+919876543210');
    expect(indianMobile.parse('+91-98765-43210')).toBe('+919876543210');
    expect(indianMobile.safeParse('12345').success).toBe(false);
    expect(indianMobile.safeParse('+915876543210').success).toBe(false);
  });

  it('normalises money strings and rejects floats', () => {
    expect(money.parse('99.5')).toBe('99.50');
    expect(money.parse(150)).toBe('150.00');
    expect(money.safeParse(99.99).success).toBe(false);
    expect(money.safeParse('-1').success).toBe(false);
  });

  it('validates slugs', () => {
    expect(slug.parse('Killer-Zone')).toBe('killer-zone');
    expect(slug.safeParse('-bad').success).toBe(false);
  });

  it('validates booking rules consistency', () => {
    const base = {
      slotIncrementMinutes: 30, holdMinutes: 10, minBookingMinutes: 60, maxBookingMinutes: 480, maxAdvanceDays: 30,
      advancePaymentPercent: 100, cancellationCutoffMinutes: 120, cancellationRefundPercent: 100, graceMinutes: 15,
      allowExtensions: true, maxExtensionMinutes: 120,
    };
    expect(bookingRulesSchema.safeParse(base).success).toBe(true);
    expect(bookingRulesSchema.safeParse({ ...base, minBookingMinutes: 45 }).success).toBe(false);
    expect(bookingRulesSchema.safeParse({ ...base, slotIncrementMinutes: 20 }).success).toBe(false);
  });

  it('validates tenant creation', () => {
    const r = createTenantSchema.safeParse({
      slug: 'arena', name: 'Arena', ownerName: 'Priya', ownerPhone: '9876543210', ownerEmail: 'o@example.com', planCode: 'PRO',
    });
    expect(r.success).toBe(true);
  });
});

import { contentSchemas, gameSchema, stationSchema } from '../src/index.js';

describe('URL safety in admin & content schemas', () => {
  const station = { branchId: 'c' + 'a'.repeat(24), name: 'Bay', code: 'B1', consoleType: 'PS5', maxPlayers: 2, controllerCount: 2, basePricePerHour: '100' };
  it('accepts uploaded paths and https, rejects scripts and protocol-relative URLs', () => {
    expect(stationSchema.safeParse({ ...station, images: ['/api/files/tenants/cabc/station/2026/11/x-480.webp'] }).success).toBe(true);
    expect(stationSchema.safeParse({ ...station, images: ['https://cdn.example.com/a.webp'] }).success).toBe(true);
    for (const bad of ['javascript:alert(1)', 'http://x.com/a.png', '//evil.com/a.png', '/api/files/../../etc/passwd"', '/api/files/tenants/../../x.webp']) {
      expect(stationSchema.safeParse({ ...station, images: [bad] }).success, bad).toBe(false);
    }
    const seo = { title: 'Alpha Arena Chennai', description: 'Book PS5 and PC sessions at Alpha Arena in Chennai.' };
    expect(contentSchemas.seo.safeParse({ ...seo, ogImageUrl: '/api/files/tenants/c1/og/2026/11/a.webp' }).success).toBe(true);
    expect(contentSchemas.seo.safeParse({ ...seo, ogImageUrl: '//evil.com/x.png' }).success).toBe(false);
    expect(contentSchemas.seo.safeParse({ ...seo, ogImageUrl: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('game player range and hero CTA validation', () => {
    expect(gameSchema.safeParse({ title: 'T', slug: 'tt', genre: 'ACTION', supportedConsoles: ['PS5'], minPlayers: 4, maxPlayers: 2 }).success).toBe(false);
    expect(contentSchemas.hero.safeParse({ eyebrow: '', headline: 'Hi there', subheadline: '', primaryCta: { label: '', href: '/book' }, secondaryCta: { label: 'x', href: '/' }, media: { type: 'image', url: null, alt: '' } }).success).toBe(false);
  });
});

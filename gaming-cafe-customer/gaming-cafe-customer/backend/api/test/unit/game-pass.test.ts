import { adminMembershipSaleSchema, membershipPlanSchema, membershipPurchaseSchema, officeQuoteSchema } from '@gcs/validation';
import { describe, expect, it } from 'vitest';
import { Prisma } from '../../src/generated/prisma/client.js';
import { planPrice } from '../../src/modules/growth/memberships.js';

const D = (v: string) => new Prisma.Decimal(v);
const gta = { price: D('1000.00'), passKey: 'GTA799', passKeyPrice: D('799.00') };
const pass = { name: 'GTA 6 Game pass', price: '1000', durationDays: 30, discountPercent: 0, includedHours: 10, isGamePass: true, passKey: 'gta799', passKeyPrice: '799' };

describe('game pass price', () => {
  it('charges the normal price without a key', () => {
    expect(planPrice(gta)).toEqual({ amount: '1000.00', keyUsed: false });
    expect(planPrice(gta, '  ')).toEqual({ amount: '1000.00', keyUsed: false });
  });
  it('charges the pass key price with the right key, in any case', () => {
    expect(planPrice(gta, 'GTA799')).toEqual({ amount: '799.00', keyUsed: true });
    expect(planPrice(gta, ' gta799 ')).toEqual({ amount: '799.00', keyUsed: true });
  });
  it('refuses a wrong key, and any key on a plan without one', () => {
    expect(() => planPrice(gta, 'GTA800')).toThrow(/pass key is not valid/);
    expect(() => planPrice({ price: D('500.00'), passKey: null, passKeyPrice: null }, 'GTA799')).toThrow(/pass key is not valid/);
  });
});

describe('game pass form', () => {
  it('stores the key in capitals and the key price as money', () => {
    const v = membershipPlanSchema.parse(pass);
    expect(v).toMatchObject({ isGamePass: true, passKey: 'GTA799', passKeyPrice: '799.00', price: '1000.00', includedHours: 10, durationDays: 30 });
  });
  it('needs a key price lower than the normal price when a key is set', () => {
    expect(membershipPlanSchema.safeParse({ ...pass, passKeyPrice: null }).success).toBe(false);
    expect(membershipPlanSchema.safeParse({ ...pass, passKeyPrice: '1000' }).success).toBe(false);
  });
  it('keeps plain memberships working (no key, not a pass)', () => {
    const v = membershipPlanSchema.parse({ name: 'Gold', price: '500', durationDays: 30, discountPercent: 10, includedHours: 2 });
    expect(v).toMatchObject({ isGamePass: false, passKey: null, passKeyPrice: null });
  });
  it('passes the key through when buying or selling', () => {
    expect(membershipPurchaseSchema.parse({ planId: 'c123456789012345678901234', method: 'WALLET', passKey: 'gta799' }).passKey).toBe('GTA799');
    expect(adminMembershipSaleSchema.parse({ planId: 'c123456789012345678901234', method: 'CASH', passKey: 'gta799' }).passKey).toBe('GTA799');
  });
});

describe('game pass at the counter', () => {
  it('lets the New booking price check ask to use pass hours (off by default)', () => {
    const base = { stationIds: ['cmxprl3sq00009sficjmjry2b'], date: '2026-12-20', startMinute: 600, durationMinutes: 60 };
    expect(officeQuoteSchema.parse(base).useMembershipHours).toBe(false);
    expect(officeQuoteSchema.parse({ ...base, useMembershipHours: true }).useMembershipHours).toBe(true);
  });
  it('keeps the hide-from-website setting (shown unless switched off)', () => {
    expect(membershipPlanSchema.parse(pass).showOnSite).toBe(true);
    expect(membershipPlanSchema.parse({ ...pass, showOnSite: false }).showOnSite).toBe(false);
  });
});

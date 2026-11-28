import { describe, expect, it } from 'vitest';
import { quoteSession, type PricingRuleInput } from '../src/pricing.js';
import { addDaysIso, localIsoDate, tzOffsetMinutes, zonedDayRange, zonedTimeToUtc } from '../src/timezone.js';

const TZ = 'Asia/Kolkata';
const station = { id: 'st1', branchId: 'br1', consoleType: 'PS5', basePricePerHour: '150.00' };
const rule = (o: Partial<PricingRuleInput>): PricingRuleInput => ({
  id: o.name ?? 'r', name: 'r', branchId: null, stationId: null, consoleType: null, dayType: 'ANY', startMinute: 0, endMinute: 1440,
  minPlayers: null, maxPlayers: null, pricePerHour: '100.00', extraPlayerPerHour: null, priority: 0, validFrom: null, validTo: null, isActive: true, ...o,
});
// 2026-11-18 is a Wednesday; 2026-11-21 a Saturday (IST)
const ist = (date: string, hhmm: string) => zonedTimeToUtc(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

describe('timezone helpers', () => {
  it('handles IST offsets and day ranges', () => {
    expect(tzOffsetMinutes(new Date('2026-11-18T00:00:00Z'), TZ)).toBe(330);
    expect(ist('2026-11-18', '10:00').toISOString()).toBe('2026-11-18T04:30:00.000Z');
    expect(zonedDayRange('2026-11-18', TZ)).toEqual({ start: new Date('2026-11-17T18:30:00.000Z'), end: new Date('2026-11-18T18:30:00.000Z') });
    expect(localIsoDate(new Date('2026-11-17T19:00:00Z'), TZ)).toBe('2026-11-18');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('works for DST zones too', () => {
    expect(tzOffsetMinutes(new Date('2026-07-01T12:00:00Z'), 'Europe/London')).toBe(60);
    expect(zonedTimeToUtc('2026-07-01', 600, 'Europe/London').toISOString()).toBe('2026-07-01T09:00:00.000Z');
  });
});

describe('quoteSession', () => {
  it('falls back to the station base price', () => {
    const q = quoteSession({ station, rules: [], holidays: [], startAt: ist('2026-11-18', '14:00'), durationMinutes: 90, players: 1, timeZone: TZ });
    expect(q.subtotal).toBe('225.00');
    expect(q.segments).toHaveLength(1);
    expect(q.segments[0]).toMatchObject({ ruleName: 'Base price', hourlyRate: '150.00', minutes: 90 });
  });

  it('prorates across an off-peak → peak boundary', () => {
    const offPeak = rule({ name: 'off-peak', dayType: 'WEEKDAY', startMinute: 600, endMinute: 960, pricePerHour: '120.00', priority: 10 });
    const q = quoteSession({ station, rules: [offPeak], holidays: [], startAt: ist('2026-11-18', '15:00'), durationMinutes: 120, players: 1, timeZone: TZ });
    expect(q.segments.map((s) => [s.ruleName, s.minutes, s.amount])).toEqual([
      ['off-peak', 60, '120.00'],
      ['Base price', 60, '150.00'],
    ]);
    expect(q.subtotal).toBe('270.00');
  });

  it('weekend, holiday and priority/specificity resolution', () => {
    const rules = [
      rule({ name: 'weekend', dayType: 'WEEKEND', pricePerHour: '180.00', priority: 10 }),
      rule({ name: 'holiday', dayType: 'HOLIDAY', pricePerHour: '200.00', priority: 30 }),
      rule({ name: 'ps5-any', consoleType: 'PS5', pricePerHour: '160.00', priority: 10 }),
      rule({ name: 'other-console', consoleType: 'PC', pricePerHour: '1.00', priority: 99 }),
    ];
    const sat = quoteSession({ station, rules, holidays: [], startAt: ist('2026-11-21', '12:00'), durationMinutes: 60, players: 1, timeZone: TZ });
    expect(sat.segments[0]!.ruleName).toBe('ps5-any'); // same priority as weekend, more specific
    const holiday = quoteSession({ station, rules, holidays: [{ date: '2026-11-18', branchId: null }], startAt: ist('2026-11-18', '12:00'), durationMinutes: 60, players: 1, timeZone: TZ });
    expect(holiday.subtotal).toBe('200.00');
    const otherBranchHoliday = quoteSession({ station, rules, holidays: [{ date: '2026-11-18', branchId: 'br2' }], startAt: ist('2026-11-18', '12:00'), durationMinutes: 60, players: 1, timeZone: TZ });
    expect(otherBranchHoliday.segments[0]!.ruleName).toBe('ps5-any');
  });

  it('applies player-based pricing and player limits', () => {
    const group = rule({ name: 'group', minPlayers: 2, maxPlayers: 4, pricePerHour: '200.00', extraPlayerPerHour: '40.00', priority: 5 });
    expect(quoteSession({ station, rules: [group], holidays: [], startAt: ist('2026-11-18', '12:00'), durationMinutes: 60, players: 4, timeZone: TZ }).subtotal).toBe('280.00');
    expect(quoteSession({ station, rules: [group], holidays: [], startAt: ist('2026-11-18', '12:00'), durationMinutes: 60, players: 1, timeZone: TZ }).subtotal).toBe('150.00');
  });

  it('respects validity windows and inactive rules, and spans midnight', () => {
    const promo = rule({ name: 'promo', pricePerHour: '50.00', priority: 50, validFrom: ist('2026-11-18', '00:00'), validTo: ist('2026-11-19', '00:00') });
    const off = rule({ name: 'off', pricePerHour: '1.00', priority: 99, isActive: false });
    const q = quoteSession({ station, rules: [promo, off], holidays: [], startAt: ist('2026-11-18', '23:00'), durationMinutes: 120, players: 1, timeZone: TZ });
    expect(q.segments.map((s) => s.ruleName)).toEqual(['promo', 'Base price']);
    expect(q.subtotal).toBe('200.00');
  });

  it('validates inputs', () => {
    expect(() => quoteSession({ station, rules: [], holidays: [], startAt: ist('2026-11-18', '12:00'), durationMinutes: 50, players: 1, timeZone: TZ })).toThrow();
    expect(() => quoteSession({ station, rules: [], holidays: [], startAt: ist('2026-11-18', '12:00'), durationMinutes: 60, players: 0, timeZone: TZ })).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { DEFAULT_PRICE_LIST, priceListAmount, quoteSession } from '../src/pricing.js';

describe('price list pricing', () => {
  const list = DEFAULT_PRICE_LIST;
  it('charges the 30-minute and 1-hour prices per group size', () => {
    expect(priceListAmount(list, 1, 30)?.amount).toBe('55.00');
    expect(priceListAmount(list, 1, 60)?.amount).toBe('99.00');
    expect(priceListAmount(list, 2, 60)?.amount).toBe('149.00');
    expect(priceListAmount(list, 4, 30)?.amount).toBe('199.00');
    expect(priceListAmount(list, 4, 60)?.amount).toBe('249.00');
  });
  it('adds full hours and the remaining part', () => {
    expect(priceListAmount(list, 1, 120)?.amount).toBe('198.00');
    expect(priceListAmount(list, 1, 90)?.amount).toBe('154.00');
    expect(priceListAmount(list, 3, 45)?.amount).toBe('199.00');
    expect(priceListAmount(list, 2, 15)?.amount).toBe('99.00');
  });
  it('uses the largest listed group for bigger groups', () => {
    expect(priceListAmount(list, 6, 60)?.amount).toBe('249.00');
  });
  it('decides the quote when given, ignoring rules and base price', () => {
    const q = quoteSession({
      priceList: list,
      station: { id: 's', branchId: 'b', consoleType: 'PS5', basePricePerHour: '280.00' },
      rules: [],
      holidays: [],
      startAt: new Date('2026-12-12T05:30:00Z'),
      durationMinutes: 60,
      players: 2,
      timeZone: 'Asia/Kolkata',
    });
    expect(q.subtotal).toBe('149.00');
    expect(q.segments[0]?.ruleName).toBe('Price list');
  });
});

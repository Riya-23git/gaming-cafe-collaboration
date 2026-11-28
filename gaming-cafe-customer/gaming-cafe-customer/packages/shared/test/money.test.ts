import { describe, expect, it } from 'vitest';
import { addMoney, formatINR, fromPaise, mulMoney, percentOf, priceForMinutes, subtractMoney, toPaise } from '../src/money.js';

describe('money', () => {
  it('parses and formats without float drift', () => {
    expect(toPaise('0.10') + toPaise('0.20')).toBe(30n);
    expect(addMoney('0.10', '0.20')).toBe('0.30');
    expect(fromPaise(toPaise('1499.5'))).toBe('1499.50');
    expect(subtractMoney('100.00', '0.01')).toBe('99.99');
  });

  it('rejects floats and malformed input', () => {
    expect(() => toPaise(0.1)).toThrow();
    expect(() => toPaise('12.345')).toThrow();
    expect(() => toPaise('abc')).toThrow();
  });

  it('computes hourly prices for partial hours with half-up rounding', () => {
    expect(priceForMinutes('150.00', 90)).toBe('225.00');
    expect(priceForMinutes('99.00', 45)).toBe('74.25');
    expect(priceForMinutes('100.00', 20)).toBe('33.33');
    expect(priceForMinutes('100.00', 50)).toBe('83.33');
  });

  it('computes percentages (GST) exactly', () => {
    expect(percentOf('999.00', '18')).toBe('179.82');
    expect(percentOf('100.00', '2.5')).toBe('2.50');
    expect(mulMoney('10.00', 1n, 3n)).toBe('3.33');
  });

  it('formats INR with Indian grouping', () => {
    expect(formatINR('1234567.50')).toBe('₹12,34,567.50');
    expect(formatINR('999.00')).toBe('₹999.00');
  });
});

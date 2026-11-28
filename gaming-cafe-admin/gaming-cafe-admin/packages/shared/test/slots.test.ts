import { describe, expect, it } from 'vitest';
import { atomicSlotsFor, isOnGrid, rangesOverlap, validateDuration, zonedParts } from '../src/slots.js';

describe('slot grid', () => {
  it('expands a booking into 15-minute atomic slots', () => {
    const start = new Date('2026-11-20T12:30:00.000Z');
    const slots = atomicSlotsFor(start, 60);
    expect(slots.map((s) => s.toISOString())).toEqual([
      '2026-11-20T12:30:00.000Z',
      '2026-11-20T12:45:00.000Z',
      '2026-11-20T13:00:00.000Z',
      '2026-11-20T13:15:00.000Z',
    ]);
  });

  it('rejects off-grid starts and durations', () => {
    expect(() => atomicSlotsFor(new Date('2026-11-20T12:10:00Z'), 60)).toThrow();
    expect(() => atomicSlotsFor(new Date('2026-11-20T12:15:00Z'), 50)).toThrow();
    expect(isOnGrid(new Date('2026-11-20T12:30:00Z'), 30)).toBe(true);
    expect(isOnGrid(new Date('2026-11-20T12:45:00Z'), 30)).toBe(false);
  });

  it('a 30-min-grid booking and a 15-min-grid booking that overlap share an atomic slot', () => {
    const a = atomicSlotsFor(new Date('2026-11-20T12:00:00Z'), 60).map((d) => d.getTime());
    const b = atomicSlotsFor(new Date('2026-11-20T12:45:00Z'), 30).map((d) => d.getTime());
    expect(a.some((t) => b.includes(t))).toBe(true);
  });

  it('detects half-open overlaps', () => {
    const t = (s: string) => new Date(`2026-11-20T${s}:00Z`);
    expect(rangesOverlap(t('10:00'), t('11:00'), t('11:00'), t('12:00'))).toBe(false);
    expect(rangesOverlap(t('10:00'), t('11:00'), t('10:45'), t('12:00'))).toBe(true);
  });

  it('validates durations against tenant rules', () => {
    const rules = { incrementMinutes: 30, minMinutes: 60, maxMinutes: 240 };
    expect(validateDuration(90, rules)).toBeNull();
    expect(validateDuration(45, rules)).toMatch(/multiple/);
    expect(validateDuration(30, rules)).toMatch(/Minimum/);
    expect(validateDuration(300, rules)).toMatch(/Maximum/);
  });

  it('converts UTC instants to Asia/Kolkata wall clock', () => {
    // 2026-11-20T18:45Z = 2026-11-21 00:15 IST (Saturday)
    const p = zonedParts(new Date('2026-11-20T18:45:00Z'));
    expect(p).toEqual({ isoDate: '2026-11-21', weekday: 6, minuteOfDay: 15 });
  });
});

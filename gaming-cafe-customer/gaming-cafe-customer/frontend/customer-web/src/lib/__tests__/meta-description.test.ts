import { describe, expect, it } from 'vitest';
import { metaDescription } from '../format.js';

describe('metaDescription', () => {
  it('prefers the first part long enough to be a useful snippet', () => {
    const own = 'A full evening of FIFA on PS5 with knockout rounds, finals on the big screen and prizes for the top three.';
    expect(metaDescription(own, 'fallback summary')).toBe(own);
    expect(metaDescription('Bring your controller', 'Weekend Cup: solo FIFA 25 tournament at Demo Cafe, Chennai on Sat 21 Nov, 6:00 pm. Entry ₹200, 32 slots.')).toMatch(/^Weekend Cup: solo FIFA 25/);
  });
  it('clamps to 160 characters at a word boundary', () => {
    const long = 'Snacks and drinks served to your station: '.concat('Masala fries, Cold coffee, Paneer roll, '.repeat(6));
    const d = metaDescription(long);
    expect(d.length).toBeLessThanOrEqual(160);
    expect(d.endsWith('…')).toBe(true);
    expect(d).not.toMatch(/,…$/);
  });
  it('collapses whitespace and ignores empty parts', () => {
    expect(metaDescription(null, undefined, '  Two\n words  ')).toBe('Two words');
  });
});

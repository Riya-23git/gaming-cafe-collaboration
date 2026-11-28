import { describe, expect, it } from 'vitest';
import { startOptions } from '../../components/QuickBook.js';
import { durationLabel, inr, minuteLabel, parseMarkdown, srcSetFor, telLink, whatsappLink } from '../format.js';
import { dictionaries, translate } from '../i18n.js';
import type { Branch } from '../types.js';

describe('srcSetFor', () => {
  it('derives only the variants that exist (never upscaled)', () => {
    expect(srcSetFor('/api/files/tenants/t1/gallery/abc-1600.webp')).toBe(
      '/api/files/tenants/t1/gallery/abc-480.webp 480w, /api/files/tenants/t1/gallery/abc-960.webp 960w, /api/files/tenants/t1/gallery/abc-1600.webp 1600w',
    );
    expect(srcSetFor('/api/files/tenants/t1/gallery/abc-480.webp')).toBeUndefined();
    expect(srcSetFor('https://cdn.example.com/photo.jpg')).toBeUndefined();
    expect(srcSetFor(null)).toBeUndefined();
  });
});

describe('contact links', () => {
  it('builds wa.me links with the India country code and refuses junk numbers', () => {
    expect(whatsappLink('98400 12345', 'Hi & bye')).toBe('https://wa.me/919840012345?text=Hi%20%26%20bye');
    expect(whatsappLink('+91 98400-12345', 'x')).toBe('https://wa.me/919840012345?text=x');
    expect(whatsappLink('12345', 'x')).toBeNull();
    expect(whatsappLink(null, 'x')).toBeNull();
    expect(telLink('+91 98400 12345')).toBe('tel:+919840012345');
    expect(telLink('')).toBeNull();
  });
});

describe('formatting', () => {
  it('prices, minutes and durations', () => {
    expect(inr('150.00')).toBe('₹150');
    expect(inr('149.50')).toBe('₹149.50');
    expect(inr('125000.00')).toBe('₹1,25,000');
    expect(minuteLabel(0)).toBe('12:00 am');
    expect(minuteLabel(13 * 60 + 30)).toBe('1:30 pm');
    expect(durationLabel(90)).toBe('1 hr 30 min');
    expect(durationLabel(30)).toBe('30 min');
  });
});

describe('parseMarkdown (safe subset)', () => {
  it('parses headings, lists and paragraphs; raw HTML stays text', () => {
    const blocks = parseMarkdown('## Rules\n\n- One\n- Two\n\n1. First\n2. Second\n\n<script>alert(1)</script> hello\nworld');
    expect(blocks).toEqual([
      { type: 'h2', items: ['Rules'] },
      { type: 'ul', items: ['One', 'Two'] },
      { type: 'ol', items: ['First', 'Second'] },
      { type: 'p', items: ['<script>alert(1)</script> hello world'] },
    ]);
  });
});

describe('quick-book start times', () => {
  const branch = (hours: Branch['openingHours']) => ({ id: 'b1', openingHours: hours }) as Branch;
  // 2026-11-16 is a Monday.
  it('fit the duration inside opening hours on a 30-minute grid', () => {
    const b = branch({ mon: [{ open: '10:00', close: '13:00' }] });
    expect(startOptions([b], undefined, '2026-11-16', '2026-11-15', 0, 60)).toEqual([600, 630, 660, 690, 720]);
    expect(startOptions([b], undefined, '2026-11-17', '2026-11-15', 0, 60)).toEqual([]);
  });
  it('skip times already past today and merge branches', () => {
    const b1 = branch({ mon: [{ open: '10:00', close: '12:00' }] });
    const b2 = { ...branch({ mon: [{ open: '11:00', close: '13:00' }] }), id: 'b2' } as Branch;
    expect(startOptions([b1, b2], undefined, '2026-11-16', '2026-11-16', 640, 60)).toEqual([660, 690, 720]);
    expect(startOptions([b1, b2], 'b1', '2026-11-16', '2026-11-16', 0, 60)).toEqual([600, 630, 660]);
  });
});

describe('i18n', () => {
  it('Tamil dictionary covers every key and interpolates', () => {
    expect(Object.keys(dictionaries.ta).sort()).toEqual(Object.keys(dictionaries.en).sort());
    expect(translate('en', 'slots_left', { n: 3, m: 16 })).toBe('3 of 16 slots left');
    expect(translate('ta', 'nav_stations')).toBe('நிலையங்கள்');
  });
});

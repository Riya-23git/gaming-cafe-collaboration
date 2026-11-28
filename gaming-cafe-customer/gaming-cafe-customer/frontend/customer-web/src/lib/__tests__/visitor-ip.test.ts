import { describe, expect, it } from 'vitest';
import { visitorIp } from '../../../server/api.js';

describe('visitorIp (SSR → API rate limits per visitor)', () => {
  it('prefers nginx X-Real-IP, falls back to the first X-Forwarded-For entry', () => {
    expect(visitorIp({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })).toBe('203.0.113.7');
    expect(visitorIp({ 'x-forwarded-for': '198.51.100.1, 10.0.0.2' })).toBe('198.51.100.1');
    expect(visitorIp({ 'x-real-ip': '2001:db8::1' })).toBe('2001:db8::1');
  });
  it('ignores missing or junk values', () => {
    expect(visitorIp(undefined)).toBeUndefined();
    expect(visitorIp(null)).toBeUndefined();
    expect(visitorIp({ 'x-real-ip': 'not an ip; drop table' })).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { classifyHost, normalizeHost } from '../src/hostname.js';
import { hasPermission } from '../src/permissions.js';

const ROOT = 'yourplatform.com';

describe('hostname classification', () => {
  it('resolves tenant subdomains', () => {
    expect(classifyHost('killerzone.yourplatform.com', ROOT)).toEqual({ kind: 'tenant_subdomain', slug: 'killerzone' });
    expect(classifyHost('KillerZone.YourPlatform.com:443', ROOT)).toEqual({ kind: 'tenant_subdomain', slug: 'killerzone' });
  });

  it('treats other hosts as custom domains', () => {
    expect(classifyHost('www.killerzone.in', ROOT)).toEqual({ kind: 'custom_domain', hostname: 'www.killerzone.in' });
  });

  it('recognises platform hosts and rejects reserved / spoofed ones', () => {
    expect(classifyHost('yourplatform.com', ROOT).kind).toBe('platform_root');
    expect(classifyHost('platform.yourplatform.com', ROOT).kind).toBe('platform_admin');
    expect(classifyHost('api.yourplatform.com', ROOT).kind).toBe('invalid');
    expect(classifyHost('a.b.yourplatform.com', ROOT).kind).toBe('invalid');
    expect(classifyHost('evil.com/@killerzone.yourplatform.com', ROOT).kind).toBe('invalid');
    expect(classifyHost('127.0.0.1', ROOT).kind).toBe('invalid');
    expect(classifyHost('', ROOT).kind).toBe('invalid');
    expect(normalizeHost('[::1]:3000')).toBeNull();
  });
});

describe('permissions', () => {
  it('enforces role defaults and overrides', () => {
    expect(hasPermission('STAFF', 'pos:operate')).toBe(true);
    expect(hasPermission('STAFF', 'staff:manage')).toBe(false);
    expect(hasPermission('MANAGER', 'billing:manage')).toBe(false);
    expect(hasPermission('STAFF', 'finance:view', { grant: ['finance:view'] })).toBe(true);
    expect(hasPermission('MANAGER', 'pos:operate', { revoke: ['pos:operate'] })).toBe(false);
    expect(hasPermission('OWNER', 'billing:manage', { revoke: ['billing:manage'] })).toBe(true);
  });
});

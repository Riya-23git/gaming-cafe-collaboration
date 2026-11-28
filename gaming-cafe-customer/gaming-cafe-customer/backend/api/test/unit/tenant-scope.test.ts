import { describe, expect, it } from 'vitest';
import { scopeArgs } from '../../src/tenancy/tenant-db.js';

const A = 'tenant_a';

describe('scopeArgs (tenant-aware query rewriting)', () => {
  it('adds tenantId to every read filter', () => {
    expect(scopeArgs('Station', 'findMany', { where: { isActive: true } }, A)).toEqual({ where: { isActive: true, tenantId: A } });
    expect(scopeArgs('Station', 'findMany', undefined, A)).toEqual({ where: { tenantId: A } });
    expect(scopeArgs('Station', 'count', {}, A)).toEqual({ where: { tenantId: A } });
    expect(scopeArgs('Station', 'findUnique', { where: { id: 'x' } }, A)).toEqual({ where: { id: 'x', tenantId: A } });
  });

  it('keeps OR clauses inside the tenant boundary', () => {
    const out = scopeArgs('User', 'findMany', { where: { OR: [{ phone: '1' }, { email: 'e' }] } }, A);
    expect(out.where).toEqual({ OR: [{ phone: '1' }, { email: 'e' }], tenantId: A });
  });

  it('scopes update / delete targets', () => {
    expect(scopeArgs('Booking', 'update', { where: { id: 'b' }, data: { notes: 'x' } }, A).where).toEqual({ id: 'b', tenantId: A });
    expect(scopeArgs('Booking', 'deleteMany', { where: {} }, A).where).toEqual({ tenantId: A });
  });

  it('stamps tenantId on creates (single and batch)', () => {
    expect(scopeArgs('Game', 'create', { data: { title: 't' } }, A).data).toEqual({ title: 't', tenantId: A });
    expect(scopeArgs('Game', 'createMany', { data: [{ title: 'a' }, { title: 'b' }] }, A).data).toEqual([
      { title: 'a', tenantId: A },
      { title: 'b', tenantId: A },
    ]);
  });

  it('rejects any attempt to target another tenant', () => {
    expect(() => scopeArgs('Station', 'findMany', { where: { tenantId: 'tenant_b' } }, A)).toThrow(/Cross-tenant/);
    expect(() => scopeArgs('Branch', 'findUnique', { where: { tenantId_slug: { tenantId: 'tenant_b', slug: 'x' } } }, A)).toThrow(/Cross-tenant/);
    expect(() => scopeArgs('Game', 'create', { data: { title: 't', tenantId: 'tenant_b' } }, A)).toThrow(/Cross-tenant/);
    expect(() => scopeArgs('Game', 'create', { data: { title: 't', tenant: { connect: { id: 'tenant_b' } } } }, A)).toThrow(/tenant/);
    expect(() => scopeArgs('Game', 'update', { where: { id: 'g' }, data: { tenantId: 'tenant_b' } }, A)).toThrow(/Changing tenant/);
    expect(() => scopeArgs('Game', 'upsert', { where: { id: 'g' }, create: { tenantId: 'tenant_b' }, update: {} }, A)).toThrow();
  });

  it('accepts a matching tenantId supplied from context', () => {
    expect(scopeArgs('Game', 'create', { data: { title: 't', tenantId: A } }, A).data).toEqual({ title: 't', tenantId: A });
  });
});

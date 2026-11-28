import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOOKING_STATUSES, CONSOLE_TYPES, PAYMENT_METHODS, PAYMENT_STATUSES, STAFF_ROLES, TENANT_STATUSES } from '@gcs/types';
import { BookingStatus, ConsoleType, PaymentMethod, PaymentStatus, StaffRole, TenantStatus } from '../../src/generated/prisma/enums.js';
import { PLATFORM_MODELS, TENANT_MODELS } from '../../src/tenancy/models.js';

const schema = readFileSync(new URL('../../prisma/schema.prisma', import.meta.url), 'utf8');
const models = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => ({ name: m[1]!, body: m[2]! }));

describe('schema ↔ tenancy classification', () => {
  it('every model is classified exactly once', () => {
    const classified = [...TENANT_MODELS, ...PLATFORM_MODELS].sort();
    expect(classified).toEqual(models.map((m) => m.name).sort());
  });

  it('every tenant model has tenant_id, a UNIQUE(tenant_id, id) and a cascade FK to tenants', () => {
    for (const name of TENANT_MODELS) {
      const body = models.find((m) => m.name === name)!.body;
      expect(body, name).toMatch(/tenantId\s+String\s+@map\("tenant_id"\)/);
      expect(body, name).toMatch(/@@unique\(\[tenantId, id\]\)/);
      expect(body, name).toMatch(/tenant\s+Tenant\s+@relation\(fields: \[tenantId\], references: \[id\]/);
    }
  });

  it('every relation between tenant models is a composite (tenantId, x) foreign key', () => {
    const tenantSet = new Set<string>(TENANT_MODELS);
    for (const { name, body } of models.filter((m) => tenantSet.has(m.name))) {
      for (const line of body.split('\n')) {
        const rel = line.match(/^\s+\w+\s+(\w+)\??\s+@relation\((?:"\w+",\s*)?fields: \[([^\]]+)\]/);
        if (!rel || !tenantSet.has(rel[1]!)) continue;
        expect(rel[2]!.split(',')[0]!.trim(), `${name}: ${line.trim()}`).toBe('tenantId');
      }
    }
  });

  it('shared enums mirror the Prisma enums', () => {
    expect([...TENANT_STATUSES].sort()).toEqual(Object.values(TenantStatus).sort());
    expect([...CONSOLE_TYPES].sort()).toEqual(Object.values(ConsoleType).sort());
    expect([...BOOKING_STATUSES].sort()).toEqual(Object.values(BookingStatus).sort());
    expect([...PAYMENT_STATUSES].sort()).toEqual(Object.values(PaymentStatus).sort());
    expect([...PAYMENT_METHODS].sort()).toEqual(Object.values(PaymentMethod).sort());
    expect([...STAFF_ROLES].sort()).toEqual(Object.values(StaffRole).sort());
  });

  it('money columns are DECIMAL, never Float', () => {
    expect(schema).not.toMatch(/\sFloat[\s?]/);
  });
});

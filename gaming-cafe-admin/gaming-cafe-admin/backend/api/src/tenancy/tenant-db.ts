import { AppError } from '../lib/errors.js';
import { basePrisma, type BasePrismaClient } from '../lib/prisma.js';
import { requireTenantId } from './context.js';
import { isPlatformModel, isTenantModel } from './models.js';

type Args = Record<string, unknown>;

const WHERE_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'upsert',
]);
const CREATE_OPS = new Set(['create', 'createMany', 'createManyAndReturn']);
const RAW_OPS = new Set(['$queryRaw', '$executeRaw', '$queryRawUnsafe', '$executeRawUnsafe', '$runCommandRaw', '$queryRawTyped']);

function isPlainObject(v: unknown): v is Args {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

/** Reject any caller-supplied tenantId that does not match the context (top level or in compound unique keys). */
function assertWhereTenant(where: Args, tenantId: string, model: string): void {
  for (const [key, value] of Object.entries(where)) {
    if (key === 'tenantId' && value !== tenantId) {
      throw new AppError('FORBIDDEN', `Cross-tenant filter rejected on ${model}`);
    }
    if (key.startsWith('tenantId_') && isPlainObject(value) && 'tenantId' in value && value.tenantId !== tenantId) {
      throw new AppError('FORBIDDEN', `Cross-tenant compound key rejected on ${model}`);
    }
  }
}

function scopeData(data: unknown, tenantId: string, model: string): Args {
  if (!isPlainObject(data)) throw new AppError('BAD_REQUEST', `Invalid data for ${model}`);
  if ('tenant' in data) {
    throw new AppError('FORBIDDEN', `Relation writes to "tenant" are not allowed on ${model}; tenant is set from context`);
  }
  if ('tenantId' in data && data.tenantId !== tenantId) {
    throw new AppError('FORBIDDEN', `Cross-tenant write rejected on ${model}`);
  }
  return { ...data, tenantId };
}

function assertNoTenantChange(data: unknown, tenantId: string, model: string): void {
  if (!isPlainObject(data)) return;
  if ('tenant' in data) throw new AppError('FORBIDDEN', `Changing tenant is not allowed on ${model}`);
  if ('tenantId' in data && data.tenantId !== tenantId) throw new AppError('FORBIDDEN', `Changing tenant is not allowed on ${model}`);
}

/**
 * Pure argument rewriter — exported for unit tests. Given a tenant model operation, returns args that
 * are guaranteed to be confined to `tenantId`.
 */
export function scopeArgs(model: string, operation: string, rawArgs: unknown, tenantId: string): Args {
  const args: Args = isPlainObject(rawArgs) ? { ...rawArgs } : {};

  if (WHERE_OPS.has(operation)) {
    const where = isPlainObject(args.where) ? args.where : {};
    assertWhereTenant(where, tenantId, model);
    args.where = { ...where, tenantId };
  }

  if (CREATE_OPS.has(operation)) {
    args.data = Array.isArray(args.data) ? args.data.map((d) => scopeData(d, tenantId, model)) : scopeData(args.data, tenantId, model);
  }

  if (operation === 'upsert') {
    args.create = scopeData(args.create, tenantId, model);
    assertNoTenantChange(args.update, tenantId, model);
  }

  if (operation === 'update' || operation === 'updateMany' || operation === 'updateManyAndReturn') {
    assertNoTenantChange(args.data, tenantId, model);
  }

  return args;
}

function buildTenantClient(base: BasePrismaClient) {
  return base.$extends({
    name: 'tenant-isolation',
    query: {
      async $allOperations({ model, operation, args, query }) {
        if (!model) {
          if (RAW_OPS.has(operation)) {
            throw new AppError('FORBIDDEN', 'Raw SQL is not available on the tenant data layer. Use a reviewed repository on platformDb with explicit tenant filters.');
          }
          return query(args);
        }
        if (isPlatformModel(model)) {
          throw new AppError('FORBIDDEN', `Platform model ${model} is not accessible through the tenant data layer`);
        }
        if (!isTenantModel(model)) {
          throw new AppError('INTERNAL_ERROR', `Model ${model} is not classified as tenant or platform`);
        }
        const tenantId = requireTenantId();
        return query(scopeArgs(model, operation, args, tenantId) as typeof args);
      },
    },
  });
}

export type TenantDb = ReturnType<typeof buildTenantClient>;

let tenantClient: TenantDb | undefined;

/**
 * The tenant-aware Prisma client. Every query is automatically filtered by the tenant in the current
 * AsyncLocalStorage context; queries without a tenant context throw TENANT_CONTEXT_MISSING.
 */
export function tenantDb(): TenantDb {
  tenantClient ??= buildTenantClient(basePrisma());
  return tenantClient;
}

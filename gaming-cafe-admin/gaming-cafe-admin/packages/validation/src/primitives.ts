import { z } from 'zod';

/** Indian mobile number → canonical E.164 (+91XXXXXXXXXX). Accepts 10 digits, 0-prefixed or +91/91-prefixed. */
export const indianMobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s()-]/g, ''))
  .transform((v) => {
    if (/^\+91[6-9]\d{9}$/.test(v)) return v;
    if (/^91[6-9]\d{9}$/.test(v)) return `+${v}`;
    if (/^0?[6-9]\d{9}$/.test(v)) return `+91${v.slice(-10)}`;
    return v;
  })
  .refine((v) => /^\+91[6-9]\d{9}$/.test(v), { message: 'Enter a valid 10-digit Indian mobile number' });

export const otpCode = z.string().regex(/^\d{6}$/, 'OTP must be 6 digits');

/** Money crosses the API as a decimal string with at most 2 fraction digits. */
export const money = z
  .union([z.string(), z.number().int()])
  .transform((v) => (typeof v === 'number' ? v.toString() : v.trim()))
  .refine((v) => /^\d{1,10}(\.\d{1,2})?$/.test(v), { message: 'Invalid amount' })
  .transform((v) => {
    const [w = '0', f = ''] = v.split('.');
    return `${BigInt(w).toString()}.${(f + '00').slice(0, 2)}`;
  });

export const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/, 'Use 3–63 lowercase letters, numbers or hyphens');

export const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/, 'Invalid hostname');

export const cuidId = z.string().regex(/^c[a-z0-9]{20,29}$/, 'Invalid id');

export const isoDateTime = z.string().datetime({ offset: true }).transform((v) => new Date(v));

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex colour');

export const locale = z.enum(['en', 'ta']);

export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type Pagination = z.infer<typeof pagination>;

type WithoutDefault<S> = S extends z.ZodDefault<infer I> ? I : S;
/**
 * Schema for a partial update (PATCH-like PUT): every field optional and NO defaults. Zod 4 applies `.default()` inside
 * `.partial()`, which would silently reset omitted fields (e.g. a staff member's branch access) on every update.
 */
export function updateSchemaOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>): z.ZodObject<{ [K in keyof T]: z.ZodOptional<WithoutDefault<T[K]>> }> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape)) shape[k] = (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional();
  return z.object(shape) as unknown as z.ZodObject<{ [K in keyof T]: z.ZodOptional<WithoutDefault<T[K]>> }>;
}

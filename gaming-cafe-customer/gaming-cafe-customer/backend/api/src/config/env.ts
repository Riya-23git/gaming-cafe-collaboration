import { z } from 'zod';

const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, 'base64').length === 32, 'Must be 32 random bytes, base64-encoded (openssl rand -base64 32)');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url().refine((u) => u.startsWith('mysql://') || u.startsWith('mariadb://'), 'Must be a mysql:// or mariadb:// URL'),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(10),
  REDIS_URL: z.string().url(),
  /** Root domain tenants live under: {slug}.PLATFORM_DOMAIN */
  PLATFORM_DOMAIN: z.string().min(3).toLowerCase(),
  /** Number of trusted reverse-proxy hops in front of the API (nginx = 1). Only used for client IP. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** Extra origins allowed for CORS (comma separated). Tenant hosts are allowed dynamically. */
  CORS_EXTRA_ORIGINS: z.string().default(''),
  /** AES-256-GCM key for tenant secrets (Razorpay, WhatsApp). */
  APP_ENCRYPTION_KEY: base64Key32,
  /** Pepper for OTP / token hashing (HMAC-SHA256). */
  HASH_PEPPER: z.string().min(32),
  TENANT_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  PUBLIC_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  SENTRY_DSN: z.string().url().optional(),
  /** Sentry environment / release labels (optional). */
  SENTRY_ENVIRONMENT: z.string().optional(),
  RELEASE: z.string().optional(),
  /** Bearer token for /api/internal/metrics from outside the Docker network (Prometheus elsewhere). */
  METRICS_TOKEN: z.string().min(16).optional(),
  /** HS256 signing key for access tokens (>= 32 random bytes). Rotate by deploying a new value. */
  JWT_ACCESS_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  /**
   * Sign-in codes per client IP per cafe per hour. Customers on a cafe's own Wi-Fi share one public IP, so a busy cafe
   * may need more; the per-phone limit (5/hour) and lockouts still apply to every number.
   */
  OTP_MAX_PER_IP_HOUR: z.coerce.number().int().min(5).max(1000).default(20),
  CUSTOMER_SESSION_DAYS: z.coerce.number().int().min(1).max(180).default(30),
  STAFF_SESSION_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  PLATFORM_SESSION_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  /** Secure cookies. Defaults to true in production; may be false only for http://localhost development. */
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** Razorpay REST base. Only tests point this at a local mock; production must use https. */
  RAZORPAY_API_BASE: z.string().url().default('https://api.razorpay.com/v1'),
  /** The PLATFORM's own Razorpay account, used only for SaaS subscription billing of cafes. */
  PLATFORM_RAZORPAY_KEY_ID: z.string().optional(),
  PLATFORM_RAZORPAY_KEY_SECRET: z.string().optional(),
  PLATFORM_RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  /** Custom domains: hostname cafes CNAME to (the TLS edge, e.g. domains.yourplatform.com). Defaults to {slug}.PLATFORM_DOMAIN. */
  CUSTOM_DOMAIN_TARGET: z.string().toLowerCase().optional(),
  /** Comma-separated edge IPv4 addresses, for apex domains that cannot use a CNAME. */
  CUSTOM_DOMAIN_IPS: z.string().default(''),
  /** Shared token the TLS edge (Caddy on-demand TLS) sends to /api/internal/tls-ask; loopback calls need none. */
  TLS_ASK_TOKEN: z.string().min(16).optional(),
  /** Days a cafe keeps working after a failed renewal before it is suspended. */
  BILLING_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(7),
  WHATSAPP_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v21.0'),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('Gaming Cafe Platform <no-reply@example.com>'),
  /** Run BullMQ workers inside the API process (development / small installs). */
  RUN_WORKERS_IN_PROCESS: z.enum(['true', 'false']).default('false'),
  /** Object storage: `local` (disk, served at /api/files) or `s3` (S3 / Cloudflare R2). */
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('./storage'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** Public CDN base for stored files when STORAGE_DRIVER=s3 (e.g. https://cdn.yourplatform.com). */
  STORAGE_PUBLIC_BASE_URL: z.string().url().optional(),
}).refine((e) => e.NODE_ENV !== 'production' || e.RAZORPAY_API_BASE.startsWith('https://'), { message: 'RAZORPAY_API_BASE must be https in production', path: ['RAZORPAY_API_BASE'] });

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // Compose passes unset optional variables as empty strings (`${VAR:-}`): treat those as not set.
  const parsed = envSchema.safeParse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}

export function env(): Env {
  cached ??= loadEnv();
  return cached;
}

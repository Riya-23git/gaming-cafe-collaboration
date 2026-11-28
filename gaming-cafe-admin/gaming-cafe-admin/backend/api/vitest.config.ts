import { defineConfig } from 'vitest/config';

/**
 * unit:        pure logic, no infrastructure.
 * integration: real MariaDB + Redis. Uses TEST_DATABASE_URL (a dedicated database that is migrated
 *              and truncated by test/integration/global-setup.ts — never point it at real data).
 */
const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  PLATFORM_DOMAIN: 'yourplatform.test',
  // Unit tests never connect; integration tests require TEST_DATABASE_URL (see global-setup.ts).
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'mysql://unit:unit@127.0.0.1:3306/gcs_test',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
  APP_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  HASH_PEPPER: 'test-pepper-test-pepper-test-pepper-0123',
  TENANT_CACHE_TTL_SECONDS: '60',
  PUBLIC_RATE_LIMIT_PER_MINUTE: '1000',
  JWT_ACCESS_SECRET: 'test-jwt-secret-test-jwt-secret-0123456789',
  COOKIE_SECURE: 'false',
  LOCAL_STORAGE_DIR: '/tmp/gcs-test-storage',
  // Razorpay calls go to the local mock in test/support/razorpay-mock.ts.
  RAZORPAY_API_BASE: 'http://127.0.0.1:4599/v1',
  // SaaS billing with the platform's own Razorpay account (same local double, different keys).
  PLATFORM_RAZORPAY_KEY_ID: 'rzp_test_platform',
  PLATFORM_RAZORPAY_KEY_SECRET: 'platform_secret_platform_secret',
  PLATFORM_RAZORPAY_WEBHOOK_SECRET: 'platform_webhook_secret_123',
  BILLING_GRACE_DAYS: '3',
};

export default defineConfig({
  test: {
    // Integration files share one database, so files run sequentially (unit tests are fast either way).
    fileParallelism: false,
    projects: [
      { test: { name: 'unit', include: ['test/unit/**/*.test.ts'], env: testEnv } },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          env: testEnv,
          globalSetup: ['test/integration/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});

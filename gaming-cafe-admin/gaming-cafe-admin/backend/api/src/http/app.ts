import compression from 'compression';
import { whatsappWebhookRouter } from '../modules/messaging/whatsapp-webhook.js';
import { platformBillingWebhookRouter } from '../modules/platform/billing.js';
import { tlsAskRouter } from '../modules/platform/domains.js';
import { metricsHandler, metricsMiddleware } from '../modules/system/monitoring.js';
import { platformSystemRouter } from '../modules/system/routes.js';
import { registerOperationsHooks } from '../modules/ops/index.js';
import { webhookRouter } from '../modules/payments/webhook-routes.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { classifyHost } from '@gcs/shared';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { healthRouter } from '../modules/health/routes.js';
import { publicRouter } from '../modules/public/routes.js';
import { adminResourcesRouter } from '../modules/admin/index.js';
import { filesRouter } from '../modules/admin/uploads.js';
import { customerAuthRouter, meRouter } from '../modules/auth/customer.routes.js';
import { staffAuthRouter } from '../modules/auth/staff.routes.js';
import { devRouter } from '../modules/dev/routes.js';
import { onboardingRouter } from '../modules/onboarding/routes.js';
import { platformAuditRouter } from '../modules/platform/audit-routes.js';
import { platformAnalyticsRouter } from '../modules/platform/analytics.js';
import { platformImpersonationRouter } from '../modules/platform/impersonation.js';
import { platformAuthRouter } from '../modules/platform/auth.js';
import { platformPlansRouter } from '../modules/platform/plans.js';
import { platformTenantsRouter } from '../modules/platform/tenants.js';
import { requirePlatformHost } from './middleware/tenant.js';
import { contextMiddleware } from './middleware/context.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { openApiDocument } from './openapi.js';

/**
 * CORS: the browser apps are served same-origin behind nginx (/api on every tenant host), so CORS is
 * only needed for explicitly listed extra origins (local dev servers). Arbitrary origins are refused.
 */
function corsOrigin(origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) {
  if (!origin) return cb(null, true);
  const extra = env()
    .CORS_EXTRA_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return cb(null, true);
  try {
    const { hostname, protocol } = new URL(origin);
    const kind = classifyHost(hostname, env().PLATFORM_DOMAIN).kind;
    // Platform-owned hosts over https only; custom domains are same-origin and need no CORS.
    if (protocol === 'https:' && kind !== 'invalid' && kind !== 'custom_domain') return cb(null, true);
  } catch {
    /* fall through */
  }
  cb(null, false);
}

export function createApp(): Express {
  registerOperationsHooks();
  const app = express();
  app.disable('x-powered-by');
  // Only used for req.ip (rate limits, audit). Host resolution never reads X-Forwarded-Host.
  app.set('trust proxy', env().TRUST_PROXY_HOPS);

  app.use(contextMiddleware);
  app.use(metricsMiddleware);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => res.getHeader('x-request-id') as string,
      customProps: (req) => ({ host: req.headers.host }),
      autoLogging: { ignore: (req) => req.url?.startsWith('/api/health') ?? false },
    }),
  );
  // TLS terminates at nginx, which owns HSTS; helmet sets the remaining headers.
  app.use(helmet({ contentSecurityPolicy: false, hsts: false, crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(cors({ origin: corsOrigin, credentials: true, maxAge: 600 }));
  app.use(compression());
  // Payment webhooks need the exact raw body for signature verification, so they mount before JSON parsing.
  app.use('/api/v1/webhooks/whatsapp', whatsappWebhookRouter);
  app.use('/api/v1/webhooks/platform-razorpay', platformBillingWebhookRouter);
  app.use('/api/v1/webhooks', webhookRouter);
  // JSON bodies only; image uploads use a raw parser on their own route.
  app.use(express.json({ limit: '1mb', type: (req) => (req.headers['content-type'] ?? '').startsWith('application/json') }));
  app.use(cookieParser());

  app.use('/api/health', healthRouter);
  app.use('/api/internal/tls-ask', tlsAskRouter);
  app.get('/api/internal/metrics', metricsHandler);
  app.get('/api/docs/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });
  app.use('/api/v1/public', publicRouter);
  // Customers
  app.use('/api/v1/auth', customerAuthRouter);
  app.use('/api/v1/me', meRouter);
  // Cafe Admin
  app.use('/api/v1/admin/auth', staffAuthRouter);
  app.use('/api/v1/admin', adminResourcesRouter);
  app.use('/api/files', filesRouter);
  // Super Admin (platform host only)
  app.use('/api/v1/platform/auth', platformAuthRouter);
  app.use('/api/v1/platform/tenants', requirePlatformHost, platformTenantsRouter);
  app.use('/api/v1/platform/plans', requirePlatformHost, platformPlansRouter);
  app.use('/api/v1/platform/audit', requirePlatformHost, platformAuditRouter);
  app.use('/api/v1/platform', requirePlatformHost, platformImpersonationRouter, platformAnalyticsRouter, platformSystemRouter);
  // Self-serve onboarding (platform apex only)
  app.use('/api/v1/onboarding', onboardingRouter);
  if (env().NODE_ENV === 'development') app.use('/api/dev', devRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

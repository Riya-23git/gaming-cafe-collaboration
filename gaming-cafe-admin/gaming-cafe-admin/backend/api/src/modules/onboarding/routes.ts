import { Router } from 'express';
import { RESERVED_SUBDOMAINS, SLUG_RE } from '@gcs/shared';
import { tenantSignupSchema } from '@gcs/validation';
import { env } from '../../config/env.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requirePlatformRootHost } from '../../http/middleware/tenant.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { platformAudit } from '../audit/audit.js';
import { serializePlan } from '../platform/plans.js';
import { provisionTenant } from './provision.js';

/**
 * Self-serve onboarding on the platform apex. Creates a PENDING tenant that a Super Admin approves.
 * The owner proves phone ownership on first sign-in (WhatsApp OTP on their subdomain).
 */
export const onboardingRouter: Router = Router();
onboardingRouter.use(requirePlatformRootHost);

onboardingRouter.get('/plans', async (_req, res) => {
  const plans = await platformDb().plan.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
  sendOk(res, plans.map((p) => serializePlan(p)));
});

onboardingRouter.get('/slug-available', rateLimit({ name: 'slug-check', limit: 60, windowSeconds: 60, onRedisError: 'open' }), async (req, res) => {
  const slug = String(req.query.slug ?? '').toLowerCase();
  const valid = SLUG_RE.test(slug) && !RESERVED_SUBDOMAINS.has(slug);
  const taken = valid ? Boolean(await platformDb().tenant.findUnique({ where: { slug }, select: { id: true } })) : false;
  sendOk(res, { slug, available: valid && !taken, reason: !valid ? 'invalid' : taken ? 'taken' : null });
});

onboardingRouter.post('/signup', rateLimit({ name: 'signup', limit: 5, windowSeconds: 3600, onRedisError: 'closed' }), async (req, res) => {
  const body = tenantSignupSchema.parse(req.body);
  const { tenant, hostname } = await provisionTenant({ ...body, initialStatus: 'PENDING' });
  await platformAudit({ action: 'tenant.signup', targetTenantId: tenant.id, targetType: 'tenant', targetId: tenant.id, adminId: null, metadata: { slug: tenant.slug, planCode: body.planCode } });
  sendOk(res, { tenantId: tenant.id, status: tenant.status, adminUrl: `https://${hostname}/admin/`, message: 'Thanks! Your cafe is under review. We will notify you once it is approved.', platformDomain: env().PLATFORM_DOMAIN }, undefined, 201);
});

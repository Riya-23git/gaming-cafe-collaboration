import { Router } from 'express';
import { razorpayIntegrationSchema, tenantSettingsSchema, whatsappIntegrationSchema } from '@gcs/validation';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { withPlatformAccess, platformDb } from '../../tenancy/platform-db.js';
import { invalidateTenantCache } from '../../tenancy/resolver.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { requirePermission } from '../auth/middleware.js';
import { loadIntegration, maskSecret, saveIntegration } from '../messaging/integrations.js';

/**
 * Cafe configuration (Cafe Admin). The tenants row is a platform table, so the few columns a cafe may
 * edit are updated through a narrow, audited platform path keyed by the CONTEXT tenant id.
 */
export const adminSettingsRouter: Router = Router();
// Mounted inside adminResourcesRouter, which applies requireTenantHost + requireStaff once.

async function readSettings() {
  const tenantId = requireTenantId();
  const t = await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'tenant-settings' }, reason: 'read own tenant settings' }, () => platformDb().tenant.findUniqueOrThrow({ where: { id: tenantId } }));
  return {
    name: t.name,
    legalName: t.legalName,
    gstin: t.gstin,
    slug: t.slug,
    timezone: t.timezone,
    currency: t.currency,
    defaultLocale: t.defaultLocale,
    supportedLocales: t.supportedLocales as string[],
    booking: {
      slotIncrementMinutes: t.slotIncrementMinutes,
      holdMinutes: t.holdMinutes,
      minBookingMinutes: t.minBookingMinutes,
      maxBookingMinutes: t.maxBookingMinutes,
      maxAdvanceDays: t.maxAdvanceDays,
      advancePaymentPercent: t.advancePaymentPercent,
      cancellationCutoffMinutes: t.cancellationCutoffMinutes,
      cancellationRefundPercent: t.cancellationRefundPercent,
      graceMinutes: t.graceMinutes,
      allowExtensions: t.allowExtensions,
      maxExtensionMinutes: t.maxExtensionMinutes,
    },
    loyalty: { pointsPer100: t.loyaltyPointsPer100, pointValue: t.loyaltyPointValue.toFixed(2) },
    operations: {
      gamingGstRatePercent: Number(t.gamingGstRatePercent.toFixed(2)),
      gamingSacCode: t.gamingSacCode,
      foodSacCode: t.foodSacCode,
      allowSessionPause: t.allowSessionPause,
      maxPauseMinutes: t.maxPauseMinutes,
      overtimeGraceMinutes: t.overtimeGraceMinutes,
      autoNoShow: t.autoNoShow,
      staffDiscountLimitPercent: t.staffDiscountLimitPercent,
      attendanceGraceMinutes: t.attendanceGraceMinutes,
    },
    growth: { referralReferrerPoints: t.referralReferrerPoints, referralRefereePoints: t.referralRefereePoints, birthdayOfferPercent: t.birthdayOfferPercent, birthdayOfferValidDays: t.birthdayOfferValidDays },
  };
}

adminSettingsRouter.get('/settings', requirePermission('dashboard:view'), async (_req, res) => {
  sendOk(res, await readSettings());
});

adminSettingsRouter.put('/settings', requirePermission('settings:manage'), async (req, res) => {
  const body = tenantSettingsSchema.parse(req.body);
  const tenantId = requireTenantId();
  const before = await readSettings();
  await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'tenant-settings' }, reason: 'update own tenant settings' }, () =>
    platformDb().tenant.update({
      where: { id: tenantId },
      data: {
        name: body.name,
        legalName: body.legalName,
        gstin: body.gstin,
        defaultLocale: body.defaultLocale,
        supportedLocales: body.supportedLocales,
        ...body.booking,
        ...(body.loyalty ? { loyaltyPointsPer100: body.loyalty.pointsPer100, loyaltyPointValue: body.loyalty.pointValue } : {}),
        ...(body.operations ? { ...body.operations, gamingGstRatePercent: body.operations.gamingGstRatePercent.toFixed(2) } : {}),
        ...(body.growth ?? {}),
      },
    }),
  );
  await invalidateTenantCache(tenantId);
  const after = await readSettings();
  await audit({ action: 'tenant.settings_updated', entityType: 'tenant', entityId: tenantId, before, after });
  sendOk(res, after);
});

adminSettingsRouter.get('/subscription', requirePermission('billing:manage'), async (_req, res) => {
  const tenantId = requireTenantId();
  const plan = requireTenant().plan;
  const sub = await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'tenant-subscription' }, reason: 'read own subscription' }, () =>
    platformDb().tenantSubscription.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' }, include: { plan: true } }),
  );
  const db = tenantDb();
  const [branches, stations, staff] = await Promise.all([db.branch.count(), db.station.count(), db.staff.count({ where: { isActive: true } })]);
  sendOk(res, {
    status: requireTenant().status,
    trialEndsAt: requireTenant().trialEndsAt,
    plan: sub ? { code: sub.plan.code, name: sub.plan.name, monthlyPrice: sub.plan.monthlyPrice.toFixed(2), annualPrice: sub.plan.annualPrice.toFixed(2) } : null,
    subscription: sub ? { status: sub.status, billingCycle: sub.billingCycle, currentPeriodEnd: sub.currentPeriodEnd } : null,
    features: plan?.features ?? {},
    limits: plan?.limits ?? null,
    usage: { branches, stations, staff },
  });
});

interface WaPublic {
  phoneNumberId: string;
  businessAccountId: string;
  templateLanguage: string;
}
interface RzpPublic {
  keyId: string;
}

adminSettingsRouter.get('/integrations', requirePermission('integrations:manage'), async (_req, res) => {
  const wa = await loadIntegration<WaPublic, { accessToken?: string; appSecret?: string; webhookVerifyToken?: string }>('WHATSAPP_CLOUD');
  const rzp = await loadIntegration<RzpPublic, { keySecret?: string; webhookSecret?: string }>('RAZORPAY');
  sendOk(res, {
    whatsapp: {
      ...(wa ? { status: wa.status, ...wa.publicConfig, accessToken: maskSecret(wa.secrets?.accessToken), appSecret: maskSecret(wa.secrets?.appSecret), webhookVerifyToken: maskSecret(wa.secrets?.webhookVerifyToken) } : { status: 'NOT_CONFIGURED' }),
      webhookUrl: `https://${requireTenant().slug}.${env().PLATFORM_DOMAIN}/api/v1/webhooks/whatsapp`,
    },
    razorpay: rzp
      ? { status: rzp.status, keyId: rzp.publicConfig.keyId, keySecret: maskSecret(rzp.secrets?.keySecret), webhookSecret: maskSecret(rzp.secrets?.webhookSecret), webhookUrl: `https://${requireTenant().slug}.${env().PLATFORM_DOMAIN}/api/v1/webhooks/razorpay` }
      : { status: 'NOT_CONFIGURED', webhookUrl: `https://${requireTenant().slug}.${env().PLATFORM_DOMAIN}/api/v1/webhooks/razorpay` },
  });
});

adminSettingsRouter.put('/integrations/whatsapp', requirePermission('integrations:manage'), async (req, res) => {
  const body = whatsappIntegrationSchema.parse(req.body);
  const existing = await loadIntegration<WaPublic, { accessToken?: string }>('WHATSAPP_CLOUD');
  if (!body.accessToken && !existing?.secrets?.accessToken) throw new AppError('VALIDATION_FAILED', 'Access token is required', [{ path: 'accessToken', message: 'Required' }]);
  await saveIntegration('WHATSAPP_CLOUD', { phoneNumberId: body.phoneNumberId, businessAccountId: body.businessAccountId, templateLanguage: body.templateLanguage }, { accessToken: body.accessToken, appSecret: body.appSecret, webhookVerifyToken: body.webhookVerifyToken });
  await audit({ action: 'integration.whatsapp_saved', entityType: 'tenant_integration', after: { phoneNumberId: body.phoneNumberId, businessAccountId: body.businessAccountId, tokenChanged: Boolean(body.accessToken) } });
  sendOk(res, { saved: true });
});

adminSettingsRouter.put('/integrations/razorpay', requirePermission('integrations:manage'), async (req, res) => {
  const body = razorpayIntegrationSchema.parse(req.body);
  const existing = await loadIntegration<RzpPublic, { keySecret?: string; webhookSecret?: string }>('RAZORPAY');
  if (!body.keySecret && !existing?.secrets?.keySecret) throw new AppError('VALIDATION_FAILED', 'Key secret is required', [{ path: 'keySecret', message: 'Required' }]);
  await saveIntegration('RAZORPAY', { keyId: body.keyId }, { keySecret: body.keySecret, webhookSecret: body.webhookSecret });
  await audit({ action: 'integration.razorpay_saved', entityType: 'tenant_integration', after: { keyId: body.keyId, secretChanged: Boolean(body.keySecret), webhookSecretChanged: Boolean(body.webhookSecret) } });
  sendOk(res, { saved: true });
});

/** Live credential check against the provider; marks the integration ACTIVE or INVALID. */
adminSettingsRouter.post('/integrations/:provider/verify', requirePermission('integrations:manage'), async (req, res) => {
  const provider = req.params.provider === 'whatsapp' ? 'WHATSAPP_CLOUD' : req.params.provider === 'razorpay' ? 'RAZORPAY' : null;
  if (!provider) throw new AppError('NOT_FOUND', 'Unknown integration');
  let ok = false;
  let detail = '';
  try {
    if (provider === 'WHATSAPP_CLOUD') {
      const wa = await loadIntegration<WaPublic, { accessToken?: string }>('WHATSAPP_CLOUD');
      if (!wa?.secrets?.accessToken) throw new AppError('BAD_REQUEST', 'Save WhatsApp credentials first');
      const r = await fetch(`https://graph.facebook.com/${env().WHATSAPP_GRAPH_API_VERSION}/${wa.publicConfig.phoneNumberId}?fields=display_phone_number,verified_name`, {
        headers: { authorization: `Bearer ${wa.secrets.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      ok = r.ok;
      detail = ok ? 'Connected' : `Meta returned ${r.status}`;
    } else {
      const rz = await loadIntegration<RzpPublic, { keySecret?: string }>('RAZORPAY');
      if (!rz?.secrets?.keySecret) throw new AppError('BAD_REQUEST', 'Save Razorpay credentials first');
      const r = await fetch('https://api.razorpay.com/v1/payments?count=1', {
        headers: { authorization: `Basic ${Buffer.from(`${rz.publicConfig.keyId}:${rz.secrets.keySecret}`).toString('base64')}` },
        signal: AbortSignal.timeout(10_000),
      });
      ok = r.ok;
      detail = ok ? 'Connected' : `Razorpay returned ${r.status}`;
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    detail = 'Could not reach provider';
  }
  const row = await tenantDb().tenantIntegration.findFirst({ where: { provider } });
  if (row) await tenantDb().tenantIntegration.update({ where: { id: row.id }, data: { status: ok ? 'ACTIVE' : 'INVALID', lastVerifiedAt: new Date() } });
  await audit({ action: `integration.${req.params.provider}_verified`, entityType: 'tenant_integration', after: { ok, detail } });
  sendOk(res, { ok, detail });
});

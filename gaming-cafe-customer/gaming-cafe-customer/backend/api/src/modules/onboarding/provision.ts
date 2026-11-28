import { randomBytes } from 'node:crypto';
import { RESERVED_SUBDOMAINS, SLUG_RE } from '@gcs/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { platformDb } from '../../tenancy/platform-db.js';
import { DEFAULT_OPENING_HOURS, DEFAULT_SEQUENCES, DEFAULT_WHATSAPP_TEMPLATES, defaultSiteContent } from './defaults.js';

export interface ProvisionInput {
  cafeName: string;
  slug: string;
  city: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  planCode: string;
  /** PENDING for self-signup (awaits approval); TRIAL when a platform admin activates immediately. */
  initialStatus: 'PENDING' | 'TRIAL' | 'ACTIVE';
}

/**
 * Creates a complete, isolated tenant in ONE transaction on the platform data path:
 * tenant → subdomain → trial subscription → owner user + OWNER staff → first branch →
 * default site content, number sequences and WhatsApp templates.
 * Tenant-owned rows carry the new tenant id explicitly (this is reviewed platform code).
 */
export async function provisionTenant(input: ProvisionInput) {
  const db = platformDb();
  const slug = input.slug.toLowerCase();
  if (!SLUG_RE.test(slug) || RESERVED_SUBDOMAINS.has(slug)) throw new AppError('VALIDATION_FAILED', 'This subdomain is not available', [{ path: 'slug', message: 'Not available' }]);
  const plan = await db.plan.findUnique({ where: { code: input.planCode } });
  if (!plan || !plan.isActive) throw new AppError('VALIDATION_FAILED', 'Unknown plan', [{ path: 'planCode', message: 'Choose a valid plan' }]);
  const hostname = `${slug}.${env().PLATFORM_DOMAIN}`;
  if ((await db.tenant.findUnique({ where: { slug }, select: { id: true } })) || (await db.tenantDomain.findUnique({ where: { hostname }, select: { id: true } }))) {
    throw new AppError('CONFLICT', 'This subdomain is already taken', [{ path: 'slug', message: 'Already taken' }]);
  }

  const now = new Date();
  const trialEndsAt = input.initialStatus === 'PENDING' ? null : new Date(now.getTime() + plan.trialDays * 86_400_000);

  return db.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        slug,
        name: input.cafeName,
        status: input.initialStatus,
        planId: plan.id,
        supportedLocales: ['en', 'ta'],
        ownerEmail: input.ownerEmail,
        ownerPhone: input.ownerPhone,
        trialEndsAt,
        approvedAt: input.initialStatus === 'PENDING' ? null : now,
      },
    });
    const tenantId = tenant.id;
    await tx.tenantDomain.create({
      data: { tenantId, hostname, type: 'SUBDOMAIN', isPrimary: true, status: 'VERIFIED', verifiedAt: now, verificationToken: randomBytes(16).toString('hex'), sslStatus: 'ACTIVE' },
    });
    await tx.tenantSubscription.create({ data: { tenantId, planId: plan.id, status: 'TRIALING', trialEndsAt } });
    const owner = await tx.user.create({
      data: { tenantId, phone: input.ownerPhone, name: input.ownerName, email: input.ownerEmail, referralCode: randomBytes(4).toString('hex').toUpperCase() },
    });
    await tx.staff.create({ data: { tenantId, userId: owner.id, role: 'OWNER', allBranches: true, permissions: {}, recoveryEmail: input.ownerEmail } });
    await tx.branch.create({
      data: { tenantId, name: `${input.city} — Main Branch`, slug: 'main', addressLine1: 'Add your address in Cafe Admin', city: input.city, state: 'Tamil Nadu', postalCode: '000000', openingHours: DEFAULT_OPENING_HOURS },
    });
    for (const c of defaultSiteContent(input.cafeName, input.city)) {
      await tx.siteContent.create({ data: { tenantId, key: c.key, locale: c.locale, draft: c.value, published: c.value, version: 1, publishedAt: now } });
    }
    await tx.numberSequence.createMany({ data: DEFAULT_SEQUENCES.map((s) => ({ tenantId, ...s })) });
    await tx.notificationTemplate.createMany({
      data: DEFAULT_WHATSAPP_TEMPLATES.map((t) => ({ tenantId, key: t.key, category: t.category, body: t.body, variables: [...t.variables], channel: 'WHATSAPP' as const, locale: 'en', providerTemplateName: t.key })),
    });
    return { tenant, hostname, ownerUserId: owner.id };
  });
}

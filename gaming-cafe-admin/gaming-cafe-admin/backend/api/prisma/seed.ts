/**
 * Idempotent seed: SaaS plans, platform roles/admin, and ONE demonstration tenant.
 * All demo business details come from SEED_* environment variables and are editable later
 * through Cafe Admin — nothing here is referenced by application code.
 * No reviews, ratings or business statistics are seeded: those only ever come from real activity.
 */
import 'dotenv/config';
import { DEFAULT_WHATSAPP_TEMPLATES } from '../src/modules/onboarding/defaults.js';
import { randomBytes } from 'node:crypto';
import { basePrisma, disconnectPrisma } from '../src/lib/prisma.js';
import { requireTenantId, runAsTenant } from '../src/tenancy/context.js';
import { withPlatformAccess } from '../src/tenancy/platform-db.js';
import { provisionTenant } from '../src/modules/onboarding/provision.js';
import { loadTenantSnapshot } from '../src/tenancy/resolver.js';
import { tenantDb } from '../src/tenancy/tenant-db.js';
import { disconnectRedis } from '../src/lib/redis.js';

const cfg = {
  adminEmail: process.env.SEED_PLATFORM_ADMIN_EMAIL ?? 'platform-admin@example.com',
  adminName: process.env.SEED_PLATFORM_ADMIN_NAME ?? 'Platform Owner',
  tenantSlug: process.env.SEED_TENANT_SLUG ?? 'demo-cafe',
  tenantName: process.env.SEED_TENANT_NAME ?? '[YOUR GAMING CAFE NAME]',
  ownerPhone: process.env.SEED_TENANT_OWNER_PHONE ?? '+919000000001',
  ownerName: process.env.SEED_TENANT_OWNER_NAME ?? 'Cafe Owner',
  ownerEmail: process.env.SEED_TENANT_OWNER_EMAIL ?? 'owner@example.com',
  customDomain: process.env.SEED_TENANT_CUSTOM_DOMAIN, // optional, e.g. www.killerzone.in
  platformDomain: (process.env.PLATFORM_DOMAIN ?? 'yourplatform.com').toLowerCase(),
};

const db = basePrisma();

async function seedPlatform() {
  const plans = [
    {
      code: 'BASIC', name: 'Basic', monthlyPrice: '1999.00', annualPrice: '19990.00', trialDays: 14,
      maxBranches: 1, maxStations: 10, maxStaff: 5, maxCustomers: 2000, storageLimitMb: 1024,
      features: { onlineBooking: true, pos: true, whatsappNotifications: true, foodOrdering: true, tournaments: false, memberships: false, customDomain: false, advancedReports: false },
      sortOrder: 1,
    },
    {
      code: 'PRO', name: 'Pro', monthlyPrice: '4999.00', annualPrice: '49990.00', trialDays: 14,
      maxBranches: 3, maxStations: 40, maxStaff: 25, maxCustomers: 20000, storageLimitMb: 10240,
      features: { onlineBooking: true, pos: true, whatsappNotifications: true, foodOrdering: true, tournaments: true, memberships: true, customDomain: true, advancedReports: true },
      sortOrder: 2,
    },
    {
      code: 'ENTERPRISE', name: 'Enterprise', monthlyPrice: '14999.00', annualPrice: '149990.00', trialDays: 30,
      maxBranches: 50, maxStations: 1000, maxStaff: 500, maxCustomers: 1000000, storageLimitMb: 102400,
      features: { onlineBooking: true, pos: true, whatsappNotifications: true, foodOrdering: true, tournaments: true, memberships: true, customDomain: true, advancedReports: true, marketingCampaigns: true, prioritySupport: true },
      sortOrder: 3,
    },
  ];
  for (const p of plans) {
    await db.plan.upsert({ where: { code: p.code }, create: p, update: { name: p.name, features: p.features, sortOrder: p.sortOrder } });
  }

  const role = await db.platformRole.upsert({
    where: { code: 'SUPER_ADMIN' },
    create: { code: 'SUPER_ADMIN', name: 'Super Admin', permissions: ['*'] },
    update: {},
  });
  await db.platformRole.upsert({
    where: { code: 'SUPPORT' },
    create: { code: 'SUPPORT', name: 'Support', permissions: ['tenants:read', 'tenants:impersonate', 'audit:read'] },
    update: {},
  });
  await db.platformAdmin.upsert({
    where: { email: cfg.adminEmail },
    create: { email: cfg.adminEmail, name: cfg.adminName, roleId: role.id },
    update: {},
  });
  await db.platformSetting.upsert({
    where: { key: 'platform.branding' },
    create: { key: 'platform.branding', value: { productName: 'Gaming Cafe SaaS', supportEmail: cfg.adminEmail } },
    update: {},
  });
}

async function seedTenant() {
  let tenant = await db.tenant.findUnique({ where: { slug: cfg.tenantSlug } });
  if (!tenant) {
    // New installs go through the same provisioning code as real sign-ups.
    const created = await withPlatformAccess({ actor: { type: 'SYSTEM', job: 'seed' }, reason: 'seed demo tenant' }, () =>
      provisionTenant({
        cafeName: cfg.tenantName,
        slug: cfg.tenantSlug,
        city: 'Chennai',
        ownerName: cfg.ownerName,
        ownerPhone: cfg.ownerPhone,
        ownerEmail: cfg.ownerEmail,
        planCode: 'PRO',
        initialStatus: 'ACTIVE',
      }),
    );
    tenant = created.tenant;
  }
  if (cfg.customDomain) {
    await db.tenantDomain.upsert({
      where: { hostname: cfg.customDomain.toLowerCase() },
      create: { tenantId: tenant.id, hostname: cfg.customDomain.toLowerCase(), type: 'CUSTOM', isPrimary: true, status: 'PENDING_VERIFICATION', verificationToken: randomBytes(16).toString('hex') },
      update: {},
    });
  }
  const snapshot = await loadTenantSnapshot(tenant.id);
  if (!snapshot) throw new Error('tenant snapshot missing');
  await runAsTenant(snapshot, ensureOwner);
  await runAsTenant(snapshot, seedTenantData);
  return tenant;
}

/** Installs created before Phase 2 have no owner account: add one (idempotent). */
async function ensureOwner() {
  const t = tenantDb();
  const tenantId = requireTenantId();
  const user =
    (await t.user.findFirst({ where: { phone: cfg.ownerPhone } })) ??
    (await t.user.create({ data: { tenantId, phone: cfg.ownerPhone, name: cfg.ownerName, email: cfg.ownerEmail, referralCode: randomBytes(4).toString('hex').toUpperCase() } }));
  if (!(await t.staff.findFirst({ where: { userId: user.id } }))) {
    await t.staff.create({ data: { tenantId, userId: user.id, role: 'OWNER', allBranches: true, permissions: {}, recoveryEmail: cfg.ownerEmail } });
  }
}

async function seedTenantData() {
  const t = tenantDb();
  // tenantId always comes from the async context; the data layer rejects any mismatch.
  const tenantId = requireTenantId();

  const branch =
    (await t.branch.findFirst({ orderBy: { createdAt: 'asc' } })) ??
    (await t.branch.create({
      data: {
        tenantId,
      name: 'Chennai — Main Branch',
      slug: 'chennai-main',
      addressLine1: 'Update this address in Cafe Admin',
      city: 'Chennai',
      state: 'Tamil Nadu',
      postalCode: '600001',
      country: 'IN',
      openingHours: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '10:00', close: '23:00' }]])),
      sortOrder: 0,
      },
    }));

  const stations = [
    { code: 'PS5-01', name: 'PS5 Bay 1', consoleType: 'PS5', consoleGeneration: 'PlayStation 5', screenSizeInches: '55.0', screenType: '4K HDR', maxPlayers: 4, controllerCount: 2, basePricePerHour: '150.00' },
    { code: 'PS5-02', name: 'PS5 Bay 2', consoleType: 'PS5', consoleGeneration: 'PlayStation 5', screenSizeInches: '55.0', screenType: '4K HDR', maxPlayers: 4, controllerCount: 2, basePricePerHour: '150.00' },
    { code: 'PS5P-01', name: 'PS5 Pro Lounge', consoleType: 'PS5_PRO', consoleGeneration: 'PlayStation 5 Pro', screenSizeInches: '65.0', screenType: '4K OLED 120Hz', maxPlayers: 4, controllerCount: 4, basePricePerHour: '220.00' },
    { code: 'PS4-01', name: 'PS4 Classic', consoleType: 'PS4', consoleGeneration: 'PlayStation 4 Pro', screenSizeInches: '43.0', screenType: 'Full HD', maxPlayers: 2, controllerCount: 2, basePricePerHour: '100.00' },
    { code: 'PC-01', name: 'Pro PC 1', consoleType: 'PC', consoleGeneration: 'High-end gaming PC', screenSizeInches: '27.0', screenType: '1440p 240Hz', maxPlayers: 1, controllerCount: 0, basePricePerHour: '120.00' },
    { code: 'PC-02', name: 'Pro PC 2', consoleType: 'PC', consoleGeneration: 'High-end gaming PC', screenSizeInches: '27.0', screenType: '1440p 240Hz', maxPlayers: 1, controllerCount: 0, basePricePerHour: '120.00' },
    { code: 'VR-01', name: 'VR Arena', consoleType: 'VR', consoleGeneration: 'PlayStation VR2', screenSizeInches: null, screenType: 'OLED HMD', maxPlayers: 1, controllerCount: 2, basePricePerHour: '250.00' },
    { code: 'SIM-01', name: 'Racing Rig', consoleType: 'RACING_SIM', consoleGeneration: 'Direct-drive wheel rig', screenSizeInches: '49.0', screenType: 'Curved ultrawide', maxPlayers: 1, controllerCount: 1, basePricePerHour: '300.00' },
  ] as const;

  for (const [i, s] of stations.entries()) {
    const existing = await t.station.findFirst({ where: { branchId: branch.id, code: s.code } });
    if (existing) continue;
    await t.station.create({
      data: {
        tenantId,
        branchId: branch.id,
        ...s,
        features: [],
        specifications: {},
        images: [],
        sortOrder: i,
        floorX: (i % 4) * 2,
        floorY: Math.floor(i / 4) * 2,
      },
    });
  }

  const pricing = [
    { name: 'Weekend uplift — PS5', consoleType: 'PS5', dayType: 'WEEKEND', pricePerHour: '180.00', priority: 10 },
    { name: 'Weekday off-peak — PS5 (10:00–16:00)', consoleType: 'PS5', dayType: 'WEEKDAY', startMinute: 600, endMinute: 960, pricePerHour: '120.00', priority: 20 },
    { name: 'Holiday — PS5', consoleType: 'PS5', dayType: 'HOLIDAY', pricePerHour: '200.00', priority: 30 },
  ] as const;
  for (const p of pricing) {
    if (await t.pricingRule.findFirst({ where: { name: p.name } })) continue;
    await t.pricingRule.create({ data: { tenantId, ...p } });
  }

  const games = [
    { title: 'EA SPORTS FC 25', genre: 'SPORTS', supportedConsoles: ['PS5', 'PS4', 'PC'], minPlayers: 1, maxPlayers: 4, isMultiplayer: true, isFeatured: true },
    { title: 'Gran Turismo 7', genre: 'RACING', supportedConsoles: ['PS5', 'PS4', 'RACING_SIM'], minPlayers: 1, maxPlayers: 2, isMultiplayer: true, isFeatured: true },
    { title: 'Tekken 8', genre: 'FIGHTING', supportedConsoles: ['PS5', 'PC'], minPlayers: 1, maxPlayers: 2, isMultiplayer: true, isFeatured: false },
    { title: 'Valorant', genre: 'SHOOTING', supportedConsoles: ['PC'], minPlayers: 1, maxPlayers: 1, isMultiplayer: true, isFeatured: true },
    { title: "Marvel's Spider-Man 2", genre: 'ACTION', supportedConsoles: ['PS5'], minPlayers: 1, maxPlayers: 1, isMultiplayer: false, isFeatured: false },
    { title: 'Beat Saber', genre: 'SIMULATION', supportedConsoles: ['VR'], minPlayers: 1, maxPlayers: 1, isMultiplayer: false, isFeatured: false },
  ] as const;
  for (const [i, g] of games.entries()) {
    const slug = g.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    if (await t.game.findFirst({ where: { slug } })) continue;
    await t.game.create({ data: { tenantId, ...g, supportedConsoles: [...g.supportedConsoles], slug, sortOrder: i } });
  }

  const categories = [
    { slug: 'snacks', name: 'Snacks', items: [{ name: 'Masala Fries', price: '120.00', isVeg: true }, { name: 'Chicken Nuggets', price: '180.00', isVeg: false }] },
    { slug: 'beverages', name: 'Beverages', items: [{ name: 'Filter Coffee', price: '60.00', isVeg: true }, { name: 'Cold Coffee', price: '110.00', isVeg: true }] },
    { slug: 'soft-drinks', name: 'Soft Drinks', items: [{ name: 'Lime Soda', price: '70.00', isVeg: true }] },
    { slug: 'combos', name: 'Combos', items: [{ name: 'Gamer Combo (Fries + Cold Coffee)', price: '199.00', isVeg: true }] },
  ];
  for (const [ci, c] of categories.entries()) {
    const cat = (await t.menuCategory.findFirst({ where: { slug: c.slug } })) ?? (await t.menuCategory.create({ data: { tenantId, slug: c.slug, name: c.name, sortOrder: ci } }));
    for (const [ii, item] of c.items.entries()) {
      if (await t.menuItem.findFirst({ where: { categoryId: cat.id, name: item.name } })) continue;
      await t.menuItem.create({ data: { tenantId, categoryId: cat.id, ...item, taxRatePercent: '5.00', sortOrder: ii } });
    }
  }

  const content: Array<{ key: string; locale: string; value: object }> = [
    {
      key: 'branding', locale: 'en',
      value: { primaryColor: '#8B5CF6', secondaryColor: '#06B6D4', accentColor: '#A3E635', logoUrl: null, faviconUrl: null, headingFont: 'Space Grotesk', bodyFont: 'Inter' },
    },
    {
      key: 'hero', locale: 'en',
      value: {
        eyebrow: 'Chennai’s premium gaming lounge',
        headline: 'LEVEL UP YOUR GAMING EXPERIENCE.',
        subheadline: 'Experience next-generation gaming, premium setups and unforgettable multiplayer sessions.',
        primaryCta: { label: 'Book Your Gaming Session', href: '/book' },
        secondaryCta: { label: 'Explore Gaming Stations', href: '/stations' },
        media: { type: 'image', url: null, alt: '' },
      },
    },
    {
      key: 'hero', locale: 'ta',
      value: {
        eyebrow: 'சென்னையின் பிரீமியம் கேமிங் லவுஞ்ச்',
        headline: 'உங்கள் கேமிங் அனுபவத்தை உயர்த்துங்கள்.',
        subheadline: 'அடுத்த தலைமுறை கேமிங், பிரீமியம் அமைப்புகள் மற்றும் மறக்க முடியாத மல்டிபிளேயர் அமர்வுகள்.',
        primaryCta: { label: 'உங்கள் அமர்வை முன்பதிவு செய்யுங்கள்', href: '/book' },
        secondaryCta: { label: 'நிலையங்களை ஆராயுங்கள்', href: '/stations' },
        media: { type: 'image', url: null, alt: '' },
      },
    },
    { key: 'seo', locale: 'en', value: { title: `${cfg.tenantName} — Gaming Cafe in Chennai`, description: 'Book PS5, PC, VR and racing simulator sessions online.', ogImageUrl: null } },
    // Only real, configured statistics are shown. Leave empty until the owner configures them.
    { key: 'stats', locale: 'en', value: { items: [] } },
  ];
  for (const c of content) {
    const existing = await t.siteContent.findFirst({ where: { key: c.key, locale: c.locale } });
    if (existing) continue;
    await t.siteContent.create({ data: { tenantId, key: c.key, locale: c.locale, draft: c.value, published: c.value, version: 1, publishedAt: new Date() } });
  }

  for (const seq of [
    { key: 'booking', prefix: 'BK' },
    { key: 'order', prefix: 'OD' },
    { key: 'invoice', prefix: 'INV' },
  ]) {
    if (await t.numberSequence.findFirst({ where: { key: seq.key } })) continue;
    await t.numberSequence.create({ data: { tenantId, ...seq } });
  }

  // Same list new tenants get at onboarding (single source of truth).
  const templates = DEFAULT_WHATSAPP_TEMPLATES;
  for (const tpl of templates) {
    if (await t.notificationTemplate.findFirst({ where: { key: tpl.key, channel: 'WHATSAPP', locale: 'en' } })) continue;
    await t.notificationTemplate.create({ data: { tenantId, ...tpl, variables: [...tpl.variables], channel: 'WHATSAPP', locale: 'en', providerTemplateName: tpl.key } });
  }
}

async function main() {
  await seedPlatform();
  const tenant = await seedTenant();
  console.log(`Seed complete. Platform admin: ${cfg.adminEmail}. Demo tenant: ${tenant.slug} → https://${cfg.tenantSlug}.${cfg.platformDomain}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
    await disconnectRedis();
  });

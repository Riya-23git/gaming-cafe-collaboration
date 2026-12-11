import { z } from 'zod';
import { hexColor } from './primitives.js';

/**
 * Website content blocks managed in Cafe Admin → Website. Each key has its own schema; drafts are
 * validated on save and published as-is. Keys starting with `policies.` share the policy schema.
 */
// https URLs or same-site paths only — never javascript:, data:, http: or protocol-relative //host.
const url = z
  .string()
  .trim()
  .max(500)
  .refine((u) => u === '' || /^https:\/\/[^\s"'<>]+$/.test(u) || /^\/(?!\/)[^\s"'<>]*$/.test(u), 'Use https:// or a site path')
  .transform((u) => u || null);
const optUrl = url.nullable().optional().transform((u) => u ?? null);
const text = (max: number) => z.string().trim().max(max);
const cta = z.object({ label: text(40).min(1), href: text(200).min(1) });

export const contentSchemas = {
  branding: z.object({
    primaryColor: hexColor,
    secondaryColor: hexColor,
    accentColor: hexColor,
    logoUrl: optUrl,
    faviconUrl: optUrl,
    headingFont: z.enum(['Space Grotesk', 'Rajdhani', 'Inter']),
    bodyFont: z.enum(['Inter', 'Space Grotesk']),
  }),
  hero: z.object({
    eyebrow: text(80),
    headline: text(120).min(3),
    subheadline: text(300),
    primaryCta: cta,
    secondaryCta: cta,
    media: z.object({ type: z.enum(['image', 'video']), url: optUrl, posterUrl: optUrl.optional(), alt: text(150) }),
  }),
  /** Homepage hero cards under the headline (AC, Wi-Fi, Snacks, Seating…): label, background photo, optional link. */
  facilities: z.object({
    items: z.array(z.object({ label: text(40).min(1), photoUrl: optUrl, href: optUrl })).max(6),
  }),
  /** Pricing page price list (1–4 persons × 30 minutes / 1 hour), shown as cards on the website. */
  priceList: z.object({
    title: text(40),
    items: z
      .array(z.object({ players: z.number().int().min(1).max(10), price30: z.number().int().min(0).max(100_000), price60: z.number().int().min(0).max(100_000) }))
      .max(6),
  }),
  seo: z.object({ title: text(70).min(5), description: text(160).min(20), ogImageUrl: optUrl }),
  contact: z.object({ phone: text(20), whatsapp: text(20), email: z.string().trim().max(190), note: text(300) }),
  social: z.object({ instagram: optUrl, facebook: optUrl, youtube: optUrl, x: optUrl, discord: optUrl }),
  stats: z.object({ items: z.array(z.object({ label: text(40).min(1), value: z.number().int().min(0).max(100_000_000), suffix: text(8) })).max(6) }),
  experience: z.object({
    items: z
      .array(z.object({ kind: z.enum(['PLAYSTATION', 'PC', 'VR', 'RACING', 'MULTIPLAYER', 'LOUNGE']), title: text(80).min(1), description: text(400), imageUrl: optUrl }))
      .max(8),
  }),
  faq: z.object({ items: z.array(z.object({ q: text(200).min(3), a: text(1500).min(1) })).max(40) }),
  /** brandName: the big brand text in the middle of the footer (empty → the cafe name). */
  footer: z.object({ about: text(400), brandName: text(60).optional().default('') }),
  policy: z.object({ title: text(120).min(2), body: text(30_000).min(10) }),
  offers: z.object({
    items: z
      .array(
        z.object({
          kind: z.enum(['FIRST_BOOKING', 'WEEKDAY', 'GROUP', 'BIRTHDAY', 'LOYALTY', 'REFERRAL', 'PREPAID', 'OTHER']),
          title: text(80).min(2),
          description: text(400),
          code: text(40),
          terms: text(600),
          imageUrl: optUrl,
        }),
      )
      .max(12),
  }),
} as const;

export const CONTENT_KEYS = ['branding', 'hero', 'facilities', 'priceList', 'seo', 'contact', 'social', 'stats', 'experience', 'offers', 'faq', 'footer', 'policies.privacy', 'policies.terms', 'policies.refund'] as const;
export type ContentKey = (typeof CONTENT_KEYS)[number];

export function schemaForContentKey(key: string) {
  if (!(CONTENT_KEYS as readonly string[]).includes(key)) return null;
  if (key.startsWith('policies.')) return contentSchemas.policy;
  return contentSchemas[key as keyof typeof contentSchemas];
}

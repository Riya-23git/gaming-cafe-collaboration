import type { CSSProperties } from 'react';
import type { BrandingContent } from '@gcs/types';

const HEX = /^#[0-9a-fA-F]{6}$/;

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}
function luminance([r, g, b]: [number, number, number]): number {
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}
export function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x) as [number, number];
  return (l1 + 0.05) / (l2 + 0.05);
}
const toHex = (c: [number, number, number]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/**
 * Fill + text colour for solid buttons in a tenant's brand that always meets WCAG AA (4.5:1).
 * Darkens the brand colour until white text passes; very light brands get black text instead.
 */
export function actionColors(primary: string): { fill: string; text: '#ffffff' | '#000000' } {
  if (!HEX.test(primary)) primary = '#8b5cf6';
  if (contrastRatio(primary, '#ffffff') < 4.5 && contrastRatio(primary, '#000000') >= 7) return { fill: primary.toLowerCase(), text: '#000000' };
  let c = rgb(primary);
  for (let i = 0; i < 40 && contrastRatio(toHex(c), '#ffffff') < 4.6; i++) c = c.map((v) => v * 0.95) as [number, number, number];
  return { fill: toHex(c), text: '#ffffff' };
}

/** Inline CSS variables for a tenant's brand. Invalid values are ignored (defaults apply). */
export function brandStyle(branding: Pick<BrandingContent, 'primaryColor' | 'secondaryColor' | 'accentColor'> | null | undefined): CSSProperties {
  if (!branding) return {};
  const style: Record<string, string> = {};
  if (HEX.test(branding.primaryColor)) {
    style['--brand-primary'] = branding.primaryColor;
    const a = actionColors(branding.primaryColor);
    style['--brand-action'] = a.fill;
    style['--brand-on-action'] = a.text;
  }
  if (HEX.test(branding.secondaryColor)) style['--brand-secondary'] = branding.secondaryColor;
  if (HEX.test(branding.accentColor)) style['--brand-accent'] = branding.accentColor;
  return style as CSSProperties;
}

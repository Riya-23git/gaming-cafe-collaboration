import { formatINR } from '@gcs/shared';
import type { ConsoleType } from './types.js';

export const CONSOLE_LABEL: Record<ConsoleType, string> = { PS4: 'PS4', PS5: 'PS5', PS5_PRO: 'PS5 Pro', PC: 'Gaming PC', VR: 'VR', RACING_SIM: 'Racing sim' };
export const consoleLabel = (c: string) => CONSOLE_LABEL[c as ConsoleType] ?? c;
/** ₹150 for whole rupees, ₹149.50 otherwise. */
export const inr = (v: string) => formatINR(v).replace(/\.00$/, '');

/** Times are always shown in the cafe's timezone (identical on server and client — no hydration drift). */
export function fmtTime(iso: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso)).replace(' ', '\u202f');
}
export function fmtDate(iso: string | Date, timeZone: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }, locale: 'en' | 'ta' = 'en'): string {
  return new Intl.DateTimeFormat(locale === 'ta' ? 'ta-IN' : 'en-IN', { timeZone, ...opts }).format(new Date(iso));
}
export function fmtDateTime(iso: string, timeZone: string): string {
  return `${fmtDate(iso, timeZone, { weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtTime(iso, timeZone)}`;
}
export function minuteLabel(m: number): string {
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, '0');
  return `${((h + 11) % 12) + 1}:${mm}\u202f${h < 12 ? 'am' : 'pm'}`;
}
export function durationLabel(min: number, locale: 'en' | 'ta' = 'en'): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const [hr, mn] = locale === 'ta' ? ['மணி', 'நிமி'] : ['hr', 'min'];
  return [h ? `${h} ${hr}` : '', m ? `${m} ${mn}` : ''].filter(Boolean).join(' ');
}

/** wa.me deep link (digits only, India default country code) or null when no number is configured. */
export function whatsappLink(number: string | null | undefined, text: string): string | null {
  const digits = (number ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(text)}`;
}
export const telLink = (n: string | null | undefined) => (n && n.replace(/[^\d+]/g, '').length >= 10 ? `tel:${n.replace(/[^\d+]/g, '')}` : null);

/**
 * Uploaded images are stored as WebP variants `<id>-<width>.webp` (480/960/1600/2400, never upscaled),
 * and the API returns the largest. Derive a srcset from that URL; other URLs are used as-is.
 */
const WIDTHS = [480, 960, 1600, 2400];
export function srcSetFor(url: string | null | undefined): string | undefined {
  const m = url?.match(/^(.*)-(\d+)\.webp$/);
  if (!m) return undefined;
  const max = Number(m[2]);
  const ws = WIDTHS.filter((w) => w <= max);
  return ws.length > 1 ? ws.map((w) => `${m[1]}-${w}.webp ${w}w`).join(', ') : undefined;
}

/** Very small, safe markdown subset for blog/policy bodies: paragraphs, ## headings, lists, **bold**, links. */
export interface MdBlock { type: 'h2' | 'h3' | 'p' | 'ul' | 'ol'; items: string[] }
export function parseMarkdown(src: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  for (const chunk of src.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = chunk.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    const first = lines[0]!;
    if (/^###\s/.test(first)) blocks.push({ type: 'h3', items: [first.replace(/^###\s+/, '')] });
    else if (/^##?\s/.test(first)) blocks.push({ type: 'h2', items: [first.replace(/^##?\s+/, '')] });
    else if (lines.every((l) => /^\s*[-*]\s/.test(l))) blocks.push({ type: 'ul', items: lines.map((l) => l.replace(/^\s*[-*]\s+/, '')) });
    else if (lines.every((l) => /^\s*\d+[.)]\s/.test(l))) blocks.push({ type: 'ol', items: lines.map((l) => l.replace(/^\s*\d+[.)]\s+/, '')) });
    else blocks.push({ type: 'p', items: [lines.join(' ')] });
  }
  return blocks;
}
export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Search-snippet text: the first part long enough to be useful (≥ 70 chars) — usually the author's own text,
 * else a factual summary — clamped to 160 characters at a word boundary.
 */
export function metaDescription(...parts: Array<string | null | undefined>): string {
  const clean = parts.map((p) => (p ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const text = clean.find((p) => p.length >= 70) ?? clean.join(' ');
  if (text.length <= 160) return text;
  const cut = text.slice(0, 159);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 120)).replace(/[\s,.;:–-]+$/, '')}…`;
}

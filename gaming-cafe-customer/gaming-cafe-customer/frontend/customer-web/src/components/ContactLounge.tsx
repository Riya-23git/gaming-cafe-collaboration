import type { PublicSiteBootstrap } from '@gcs/types';
import { telLink, whatsappLink } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { contactOf } from '../lib/site.js';
import { GradTitle } from './GradTitle.js';
import type { Branch } from '../lib/types.js';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const DAY_NAME: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

/** "10:00" -> "10 AM", "23:30" -> "11:30 PM". */
function h12(t: string): string {
  const [h = 0, m = 0] = t.split(':').map(Number);
  const hh = h % 12 || 12;
  return `${hh}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 || h === 24 ? 'AM' : 'PM'}`;
}
/** One line for the opening hours: "Open every day · 10 AM to 11 PM" when every day matches, else per-day lines. */
function hoursLines(hours: Branch['openingHours'], t: ReturnType<typeof useT>): string[] {
  if (!hours) return [];
  const day = (k: string) => (hours[k]?.length ? hours[k]!.map((iv) => `${h12(iv.open)} ${t('to')} ${h12(iv.close)}`).join(', ') : t('closed'));
  const all = DAYS.map(day);
  if (all.every((x) => x === all[0])) return [all[0] === t('closed') ? t('closed') : t('fl_every_day', { h: all[0]! })];
  return DAYS.map((k, i) => `${DAY_NAME[k]} · ${all[i]}`);
}
/** Pretty Indian number: +917448628134 -> "+91 74486 28134". */
const prettyPhone = (p: string) => (/^\+91\d{10}$/.test(p) ? `+91 ${p.slice(3, 8)} ${p.slice(8)}` : p);

/** Small line icons (stroke follows currentColor). */
const Icon = {
  pin: <path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11Zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />,
  phone: <path d="M5 4h3l2 5-2.5 1.5a11 11 0 0 0 6 6L15 14l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>,
  chat: <path d="M4 20l1.3-3.9A8 8 0 1 1 8 19.3L4 20Z" />,
};
const Svg = ({ d }: { d: keyof typeof Icon }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{Icon[d]}</svg>
);

/**
 * "Find the arena.": neon title, a details card per branch (address, phone/WhatsApp, hours, email, action buttons)
 * and a dark map. Used on /contact (title as h1) and in the home page contact section (title as h2).
 */
export function ContactLounge({ site, branches, as = 'h1' }: { site: PublicSiteBootstrap; branches: Branch[]; as?: 'h1' | 'h2' }) {
  const t = useT();
  const c = contactOf(site);
  const Title = as;
  const Name = as === 'h1' ? 'h2' : 'h3';
  return (
    <section className="fl" aria-labelledby="fl-title">
      <GradTitle as={Title} id="fl-title" text={t('fl_title')} className="fl-gt" />
      {c.note && <p className="fl-note">{c.note}</p>}

      {branches.map((b) => {
        const phone = b.phone ?? c.phone;
        const wa = whatsappLink(b.whatsapp ?? c.whatsapp, `Hi ${site.tenant.name}!`);
        const tel = telLink(phone);
        const address = [b.addressLine1, b.addressLine2, b.city, b.state && b.postalCode ? `${b.state} ${b.postalCode}` : b.state].filter(Boolean).join(', ');
        const mapQ = b.latitude && b.longitude ? `${b.latitude},${b.longitude}` : address;
        const directions = b.googleMapsUrl ?? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
        const hours = hoursLines(b.openingHours, t);
        const email = b.email ?? c.email;
        return (
          <div key={b.id} className="fl-grid">
            <article className="fl-card">
              <Name className="fl-name">{site.tenant.name}</Name>
              <p className="fl-sub">{b.name} · {b.city}</p>

              <dl className="fl-rows">
                <div className="fl-row fl-cyan">
                  <dt><span className="fl-ico"><Svg d="pin" /></span><span className="fl-label">{t('fl_address')}</span></dt>
                  <dd>
                    {b.addressLine1}{b.addressLine2 ? `, ${b.addressLine2}` : ''},<br />
                    {b.city}{b.state ? `, ${b.state}` : ''}{b.postalCode ? ` - ${b.postalCode}` : ''}
                  </dd>
                </div>
                {phone && (
                  <div className="fl-row fl-pink">
                    <dt><span className="fl-ico"><Svg d="phone" /></span><span className="fl-label">{t('fl_phone')}</span></dt>
                    <dd>{tel ? <a href={tel}>{prettyPhone(phone)}</a> : prettyPhone(phone)}</dd>
                  </div>
                )}
                {hours.length > 0 && (
                  <div className="fl-row fl-purple">
                    <dt><span className="fl-ico"><Svg d="clock" /></span><span className="fl-label">{t('hours')}</span></dt>
                    <dd>{hours.map((h) => <span key={h} className="block">{h}</span>)}</dd>
                  </div>
                )}
                {email && (
                  <div className="fl-row fl-cyan">
                    <dt><span className="fl-ico"><Svg d="mail" /></span><span className="fl-label">{t('email')}</span></dt>
                    <dd><a href={`mailto:${email}`}>{email}</a></dd>
                  </div>
                )}
              </dl>

              <div className="fl-actions">
                {wa && <a href={wa} target="_blank" rel="noopener" className="fl-btn fl-btn-wa"><Svg d="chat" />{t('whatsapp')}</a>}
                {tel && <a href={tel} className="fl-btn fl-btn-call"><Svg d="phone" />{t('call')}</a>}
                <a href={directions} target="_blank" rel="noopener" className="fl-btn fl-btn-call"><Svg d="pin" />{t('directions')}</a>
              </div>
            </article>

            <div className="fl-map">
              <span className="fl-map-tag"><span aria-hidden>📍</span>{b.city}{b.state ? `, ${b.state}` : ''}</span>
              <iframe title={`Map: ${b.name}`} src={`https://www.google.com/maps?q=${encodeURIComponent(mapQ)}&z=15&output=embed`} loading="eager" referrerPolicy="no-referrer-when-downgrade" />
            </div>
          </div>
        );
      })}
    </section>
  );
}

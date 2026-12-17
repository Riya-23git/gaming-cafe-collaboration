import { useId } from 'react';
import { durationLabel, inr, telLink, whatsappLink } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { Branch, FaqContent, MembershipPlan, MenuCategory, OffersContent, ReviewsData, StatsContent } from '../lib/types.js';
import { Img } from './Img.js';
import { UseGamePassButton } from './GamePassRequest.js';

export function Stars({ value, size = 'text-base' }: { value: number; size?: string }) {
  return (
    <span className={`${size} tracking-[0.15em] text-warning`} aria-label={`${value} out of 5`} role="img">
      {'★★★★★'.slice(0, Math.round(value))}
      <span className="text-line">{'★★★★★'.slice(Math.round(value))}</span>
    </span>
  );
}

/** Only published reviews from completed bookings — never invented. Hidden entirely when there are none. */
export function ReviewsBlock({ data, timeZone }: { data: ReviewsData; timeZone: string }) {
  const t = useT();
  if (!data.count) return null;
  return (
    <div>
      {data.average !== null && (
        <p className="flex flex-wrap items-baseline gap-3">
          <span className="font-stat text-6xl font-bold leading-none">{data.average.toFixed(1)}</span>
          <Stars value={data.average} size="text-xl" />
          <span className="text-sm text-muted">{t('reviews_based', { n: data.count })}</span>
        </p>
      )}
      <ul className="rail -mx-5 mt-10 flex gap-5 overflow-x-auto px-5 pb-4 md:mx-0 md:grid md:grid-cols-3 md:overflow-visible md:px-0">
        {data.items.slice(0, 6).map((r) => (
          <li key={r.id} className="w-[82vw] max-w-sm shrink-0 rounded-[1.5rem] border border-line bg-card p-6 md:w-auto md:max-w-none">
            <Stars value={r.rating} />
            {r.comment && <blockquote className="mt-4 leading-relaxed">{r.comment}</blockquote>}
            <p className="mt-5 text-sm text-muted">
              {r.name}
              {r.date && <>, <time dateTime={r.date}>{new Intl.DateTimeFormat('en-IN', { timeZone, month: 'short', year: 'numeric' }).format(new Date(r.date))}</time></>}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function FaqBlock({ faq }: { faq: FaqContent }) {
  return (
    <div className="divide-y divide-line border-y border-line">
      {faq.items.map((f, i) => (
        <details key={i} className="group py-5">
          <summary className="flex cursor-pointer list-none items-start justify-between gap-6 text-lg font-medium [&::-webkit-details-marker]:hidden">
            {f.q}
            <span aria-hidden className="mt-1 text-brand-2 transition-transform group-open:rotate-45">+</span>
          </summary>
          <p className="mt-3 max-w-3xl leading-relaxed text-muted">{f.a}</p>
        </details>
      ))}
    </div>
  );
}

export function faqJsonLd(faq: FaqContent) {
  return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.items.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) };
}

const DAYS: Array<[string, string]> = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const h12 = (hhmm: string) => {
  const h = Number(hhmm.slice(0, 2));
  return `${((h + 11) % 12) + 1}${hhmm.slice(2, 5) === ':00' ? '' : hhmm.slice(2, 5)}\u202f${h < 12 || h === 24 ? 'am' : 'pm'}`;
};

export function HoursTable({ hours }: { hours: Branch['openingHours'] }) {
  const t = useT();
  if (!hours) return null;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('hours')}</caption>
      <tbody>
        {DAYS.map(([k, label]) => (
          <tr key={k} className="border-b border-line/50 last:border-0">
            <th scope="row" className="py-2 pr-4 text-left font-normal text-muted">{label}</th>
            <td className="py-2 text-right font-stat text-base">{hours[k]?.length ? hours[k]!.map((iv) => `${h12(iv.open)} to ${h12(iv.close)}`).join(', ') : t('closed')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** `heading` keeps the outline sequential: h3 inside a titled section (default), h2 directly under the page title. */
export function BranchCard({ b, map = true, tenantName, heading = 'h3' }: { b: Branch; map?: boolean; tenantName: string; heading?: 'h2' | 'h3' }) {
  const t = useT();
  const H = heading;
  const Sub = heading === 'h2' ? 'h3' : 'h4';
  const tel = telLink(b.phone);
  const wa = whatsappLink(b.whatsapp, `Hi ${tenantName} (${b.name})!`);
  const directions = b.googleMapsUrl ?? (b.latitude && b.longitude ? `https://www.google.com/maps/dir/?api=1&destination=${b.latitude},${b.longitude}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b.addressLine1}, ${b.city}`)}`);
  return (
    <article className="grid overflow-hidden rounded-[1.75rem] border border-line bg-card lg:grid-cols-2">
      <div className="p-6 md:p-8">
        <H className="text-2xl font-bold">{b.name}</H>
        <address className="mt-3 not-italic leading-relaxed text-muted">
          {b.addressLine1}
          {b.addressLine2 && <>, {b.addressLine2}</>}
          <br />
          {b.city}, {b.state} {b.postalCode}
        </address>
        <div className="mt-5 flex flex-wrap gap-2 text-sm">
          <a href={directions} target="_blank" rel="noopener" className="rounded-full bg-brand-action px-4 py-2 font-semibold text-on-brand">{t('directions')}</a>
          {tel && <a href={tel} className="rounded-full border border-line px-4 py-2 hover:border-brand-2">{t('call')} {b.phone}</a>}
          {wa && <a href={wa} target="_blank" rel="noopener" className="rounded-full border border-line px-4 py-2 hover:border-brand-2">{t('whatsapp')}</a>}
          {b.email && <a href={`mailto:${b.email}`} className="rounded-full border border-line px-4 py-2 hover:border-brand-2">{t('email')}</a>}
        </div>
        <div className="mt-8">
          <Sub className="mb-2 text-sm font-semibold">{t('hours')}</Sub>
          <HoursTable hours={b.openingHours} />
        </div>
      </div>
      {map && b.latitude && b.longitude && (
        <iframe
          title={`Map: ${b.name}`}
          src={`https://www.google.com/maps?q=${b.latitude},${b.longitude}&z=16&output=embed`}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          className="h-72 w-full border-0 grayscale-[0.6] invert-[0.9] hue-rotate-180 lg:h-full"
        />
      )}
    </article>
  );
}

export function localBusinessJsonLd(origin: string, name: string, branches: Branch[], reviews?: ReviewsData | null, image?: string | null) {
  const dayMap: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
  return branches.map((b) => ({
    '@context': 'https://schema.org',
    '@type': 'EntertainmentBusiness',
    '@id': `${origin}/#${b.slug}`,
    name: branches.length > 1 ? `${name} ${b.name}` : name,
    url: origin,
    ...(image ? { image } : {}),
    ...(b.phone ? { telephone: b.phone } : {}),
    ...(b.email ? { email: b.email } : {}),
    currenciesAccepted: 'INR',
    address: { '@type': 'PostalAddress', streetAddress: [b.addressLine1, b.addressLine2].filter(Boolean).join(', '), addressLocality: b.city, addressRegion: b.state, postalCode: b.postalCode, addressCountry: 'IN' },
    ...(b.latitude && b.longitude ? { geo: { '@type': 'GeoCoordinates', latitude: Number(b.latitude), longitude: Number(b.longitude) } } : {}),
    ...(b.googleMapsUrl ? { hasMap: b.googleMapsUrl } : {}),
    ...(b.openingHours
      ? { openingHoursSpecification: Object.entries(b.openingHours).flatMap(([d, ivs]) => ivs.map((iv) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: dayMap[d], opens: iv.open, closes: iv.close }))) }
      : {}),
    // Rating only from real published reviews of completed bookings.
    ...(reviews?.count && reviews.average !== null ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: reviews.average, reviewCount: reviews.count, bestRating: 5, worstRating: 1 } } : {}),
  }));
}

export function StatsRow({ stats }: { stats: StatsContent }) {
  if (!stats.items.length) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-8 gap-y-10 md:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
      {stats.items.map((s) => (
        <div key={s.label}>
          <dt className="text-sm text-muted">{s.label}</dt>
          <dd className="mt-1 font-stat text-5xl font-bold leading-none md:text-6xl">
            {new Intl.NumberFormat('en-IN').format(s.value)}
            <span className="text-brand-2">{s.suffix}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function MenuBlock({ cats, limit }: { cats: MenuCategory[]; limit?: number }) {
  const t = useT();
  return (
    <div className="grid gap-12 md:grid-cols-2">
      {cats.map((c) => (
        <section key={c.id} aria-labelledby={`menu-${c.slug}`}>
          <h3 id={`menu-${c.slug}`} className="border-b border-line pb-3 text-xl font-semibold">{c.name}</h3>
          <ul className="divide-y divide-line/50">
            {c.menuItems.slice(0, limit).map((i) => (
              <li key={i.id} className={`flex gap-4 py-4 ${i.isAvailable ? '' : 'opacity-60'}`}>
                {i.imageUrl && <Img src={i.imageUrl} alt="" width={64} height={64} sizes="64px" className="h-16 w-16 shrink-0 rounded-xl object-cover" />}
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium">
                    {i.isVeg !== null && (
                      <span role="img" aria-label={i.isVeg ? t('veg') : t('nonveg')} className={`grid h-3.5 w-3.5 shrink-0 place-items-center border ${i.isVeg ? 'border-success' : 'border-danger'}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${i.isVeg ? 'bg-success' : 'bg-danger'}`} />
                      </span>
                    )}
                    {i.name}
                  </p>
                  {i.description && <p className="mt-1 text-sm text-muted">{i.description}</p>}
                </div>
                <p className="shrink-0 text-right">
                  <span className="font-stat text-xl font-bold">{inr(i.price)}</span>
                  {!i.isAvailable && <span className="block text-xs text-warning">{t('unavailable')}</span>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function OffersBlock({ offers }: { offers: OffersContent }) {
  return (
    <ul className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      {offers.items.map((o, i) => (
        <li key={i} className="flex flex-col overflow-hidden rounded-[1.5rem] border border-line bg-card">
          {o.imageUrl && <Img src={o.imageUrl} alt="" width={960} height={540} sizes="(min-width:1024px) 33vw, 100vw" className="aspect-[16/9] w-full object-cover" />}
          <div className="flex flex-1 flex-col p-6">
            <h3 className="text-xl font-semibold">{o.title}</h3>
            {o.description && <p className="mt-2 leading-relaxed text-muted">{o.description}</p>}
            {o.code && (
              <p className="mt-5 text-sm">
                Use code <code className="rounded-md border border-dashed border-brand-3/60 px-2 py-1 font-stat text-base font-bold tracking-wider text-brand-3">{o.code}</code>
              </p>
            )}
            {o.terms && <p className="mt-auto pt-5 text-xs leading-relaxed text-muted">{o.terms}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function MembershipsBlock({ plans }: { plans: MembershipPlan[] }) {
  return (
    <ul className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      {plans.map((p) => (
        <li key={p.id} className="flex flex-col rounded-[1.5rem] border border-line bg-card p-6">
          <h3 className="text-xl font-semibold">{p.name}</h3>
          <p className="mt-4 font-stat text-5xl font-bold leading-none">
            {inr(p.price)}
            <span className="ml-1 font-body text-sm font-normal text-muted">/ {p.durationDays} days</span>
          </p>
          {p.description && <p className="mt-4 text-sm leading-relaxed text-muted">{p.description}</p>}
          <ul className="mt-5 space-y-2 text-sm">
            {Number(p.includedHours) > 0 && <li>{durationLabel(Math.round(Number(p.includedHours) * 60))} of play included</li>}
            {Number(p.discountPercent) > 0 && <li>{Number(p.discountPercent)}% off every booking</li>}
            {p.benefits.map((b) => <li key={b}>{b}</li>)}
          </ul>
          {p.terms && <p className="mt-auto pt-6 text-xs text-muted">{p.terms}</p>}
        </li>
      ))}
    </ul>
  );
}

/** Accessible disclosure-free tabs fallback: plain anchor chips that filter via query string (SSR friendly). */
export function FilterChips({ options, current, param, base }: { options: Array<[string, string]>; current: string | undefined; param: string; base: string }) {
  const id = useId();
  return (
    <nav aria-labelledby={id} className="flex flex-wrap gap-2">
      <span id={id} className="sr-only">Filter</span>
      {[['', 'All'] as [string, string], ...options].map(([v, label]) => {
        const active = (current ?? '') === v;
        return (
          <a key={v || 'all'} href={v ? `${base}?${param}=${encodeURIComponent(v)}` : base} aria-current={active ? 'true' : undefined} className={`rounded-full border px-4 py-2 text-sm transition-colors ${active ? 'border-brand-2 bg-brand-2/10 text-ink' : 'border-line text-muted hover:text-ink'}`}>
            {label}
          </a>
        );
      })}
    </nav>
  );
}

/** Game pass offers as a ticket: the pass name and its price (₹1000, or ₹799 with the pass key). */
export function GamePassBlock({ passes }: { passes: MembershipPlan[] }) {
  return (
    <ul className="gp-grid">
      {passes.map((p) => (
        <li key={p.id} className="gp-item">
          {p.imageUrl && <img className="gp-img" src={p.imageUrl} alt={p.name} loading="lazy" decoding="async" />}
          <div className="gp-ticket">
          <div className="gp-ticket-main">
            <p className="gp-tag">🎮 Game pass</p>
            <h3 className="gp-name">{p.name}</h3>
          </div>
          <div className="gp-ticket-stub">
            {p.passKeyPrice ? (
              <>
                <span className="gp-old" aria-label={`Normal price ${inr(p.price)}`}>{inr(p.price)}</span>
                <span className="gp-new">{inr(p.passKeyPrice)}</span>
                <span className="gp-with">with pass key</span>
              </>
            ) : (
              <span className="gp-new">{inr(p.price)}</span>
            )}
          </div>
          </div>
          <UseGamePassButton pass={p} />
        </li>
      ))}
    </ul>
  );
}

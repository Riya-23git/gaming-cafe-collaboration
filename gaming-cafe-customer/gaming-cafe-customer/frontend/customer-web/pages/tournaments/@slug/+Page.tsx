import { useData } from 'vike-react/useData';
import { Img } from '../../../src/components/Img.js';
import { Markdown } from '../../../src/components/Markdown.js';
import { breadcrumb, Meta } from '../../../src/components/Meta.js';
import { tournamentJsonLd } from '../../../src/lib/events-ld.js';
import { fmtDateTime, inr, metaDescription, whatsappLink } from '../../../src/lib/format.js';
import { useT } from '../../../src/lib/i18n.js';
import { contactOf } from '../../../src/lib/site.js';
import { RegisterPanel } from '../../../src/tournaments/RegisterPanel.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const x = d.tournament;
  const tz = d.site.tenant.timezone;
  const registrable = x.status === 'PUBLISHED' && new Date(x.registrationClosesAt) > new Date();
  const open = registrable && x.registeredCount < x.maxSlots;
  // Online registration when the cafe's plan includes tournaments; otherwise players register with the cafe on WhatsApp.
  const online = Boolean(d.site.tenant.features?.tournaments);
  const wa = whatsappLink(contactOf(d.site).whatsapp, `Hi! I'd like to register for "${x.title}" (${fmtDateTime(x.startsAt, tz)}).`);
  const facts: Array<[string, string]> = [
    [t('starts'), fmtDateTime(x.startsAt, tz)],
    [t('register_closes'), fmtDateTime(x.registrationClosesAt, tz)],
    [t('entry'), Number(x.entryFee) ? inr(x.entryFee) : 'Free'],
    ['Format', x.format === 'TEAM' ? `Teams of ${x.teamSize}` : 'Solo'],
    ['Slots', `${x.registeredCount} of ${x.maxSlots} taken`],
    ...(x.game ? [['Game', x.game.title] as [string, string]] : []),
    ...(x.branch ? [['Venue', `${x.branch.name}, ${x.branch.city}`] as [string, string]] : []),
  ];
  return (
    <main id="main" className="pb-20">
      <Meta title={x.title} description={metaDescription(x.description, `${x.title}: ${x.format === 'TEAM' ? `${x.teamSize}-player team` : 'solo'} ${x.game ? `${x.game.title} ` : ''}tournament at ${d.site.tenant.name}${x.branch ? `, ${x.branch.city}` : ''} on ${fmtDateTime(x.startsAt, tz)}. Entry ${Number(x.entryFee) ? inr(x.entryFee) : 'free'}, ${x.maxSlots} slots.`)} image={x.bannerUrl} jsonLd={[breadcrumb(d.origin, [[t('nav_tournaments'), '/tournaments'], [x.title, `/tournaments/${x.slug}`]]), tournamentJsonLd(d.origin, d.site.tenant.name, x)]} />
      <header className="relative isolate overflow-hidden border-b border-line">
        {x.bannerUrl && <Img src={x.bannerUrl} alt="" priority sizes="100vw" className="absolute inset-0 -z-10 h-full w-full object-cover opacity-35" />}
        <div className="absolute inset-0 -z-10 bg-[linear-gradient(0deg,var(--color-bg),transparent)]" />
        <div className="mx-auto max-w-7xl px-5 pb-14 pt-32 md:px-8 md:pt-40">
          <nav aria-label="Breadcrumb" className="text-sm text-muted"><a href="/tournaments" className="hover:text-ink">{t('nav_tournaments')}</a></nav>
          <h1 className="mt-4 max-w-4xl text-[clamp(2.5rem,6vw,5rem)] font-bold leading-[1]">{x.title}</h1>
          {x.prizeInfo?.summary && <p className="mt-5 font-stat text-3xl font-bold text-brand-3">{x.prizeInfo.summary}</p>}
        </div>
      </header>
      <div className="mx-auto grid max-w-7xl gap-12 px-5 pt-12 md:px-8 lg:grid-cols-[1.3fr_0.7fr]">
        <div className="space-y-10">
          {x.description && <Markdown source={x.description} />}
          {x.prizeInfo?.places && x.prizeInfo.places.length > 0 && (
            <section aria-labelledby="prize-title">
              <h2 id="prize-title" className="text-2xl font-bold">Prizes</h2>
              <ol className="mt-4 divide-y divide-line border-y border-line">
                {x.prizeInfo.places.map((p) => <li key={p.place} className="flex justify-between py-3"><span className="text-muted">Place {p.place}</span><span className="font-semibold">{p.prize}</span></li>)}
              </ol>
            </section>
          )}
          {x.rules && (
            <section aria-labelledby="rules-title">
              <h2 id="rules-title" className="text-2xl font-bold">Rules</h2>
              <Markdown source={x.rules} />
            </section>
          )}
        </div>
        <aside className="h-fit rounded-[1.75rem] border border-line bg-card p-6 lg:sticky lg:top-24">
          <dl className="divide-y divide-line/60 text-sm">
            {facts.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-3"><dt className="text-muted">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}
          </dl>
          {registrable && online && <RegisterPanel tournament={x} color={d.site.branding?.primaryColor ?? '#8B5CF6'} />}
          {registrable && online && !open && <p className="mt-3 text-xs text-muted">All slots are taken: registering puts you on the waitlist.</p>}
          {open && !online && wa && <a href={wa} target="_blank" rel="noopener" className="mt-6 block rounded-xl bg-brand-action px-5 py-3 text-center font-semibold text-on-brand">Register on WhatsApp</a>}
          {!registrable && <p className="mt-6 text-sm text-muted">Registration is closed for this tournament.</p>}
          {registrable && !online && !open && <p className="mt-6 text-sm text-muted">All slots are taken.</p>}
        </aside>
      </div>
    </main>
  );
}

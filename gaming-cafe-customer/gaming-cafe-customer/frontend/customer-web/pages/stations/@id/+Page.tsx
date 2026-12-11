import { useState } from 'react';
import { useData } from 'vike-react/useData';
import { GameCard } from '../../../src/components/cards.js';
import { Img } from '../../../src/components/Img.js';
import { breadcrumb, Meta } from '../../../src/components/Meta.js';
import { QuickBook } from '../../../src/components/QuickBook.js';
import { consoleLabel, fmtTime, inr } from '../../../src/lib/format.js';
import { useT } from '../../../src/lib/i18n.js';
import type { Game } from '../../../src/lib/types.js';
import type { Data } from './+data.js';
import { hourFrom, sitePriceList } from '../../../src/lib/price-list.js';

const FEATURE_LABEL = (f: string) => f.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const s = d.station;
  const tz = d.site.tenant.timezone;
  const live = d.live.stations.find((x) => x.id === s.id);
  const images = s.images?.length ? s.images : ['/images/default-station.webp'];
  const [active, setActive] = useState(0);
  const branch = d.branches.filter((b) => b.id === s.branchId);
  const specs: Array<[string, string]> = [
    ['Console', [consoleLabel(s.consoleType), s.consoleGeneration].filter(Boolean).join(' ')],
    ...(s.screenSizeInches ? [['Screen', `${Number(s.screenSizeInches)}″ ${s.screenType ?? ''}`.trim()] as [string, string]] : []),
    ['Players', `Up to ${s.maxPlayers}`],
    ['Controllers', String(s.controllerCount)],
    ['Branch', `${s.branch.name}, ${s.branch.city}`],
  ];
  return (
    <main id="main" className="mx-auto max-w-7xl px-5 pb-20 pt-28 md:px-8 md:pt-36">
      <Meta title={s.name} description={`${s.name}: ${consoleLabel(s.consoleType)} station for up to ${s.maxPlayers} players at ${d.site.tenant.name}, ${inr(s.basePricePerHour)} per hour.`} image={images[0] ?? null} jsonLd={[breadcrumb(d.origin, [[t('nav_stations'), '/stations'], [s.name, `/stations/${s.id}`]])]} />
      <nav aria-label="Breadcrumb" className="text-sm text-muted"><a href="/stations" className="hover:text-ink">{t('nav_stations')}</a> / <span aria-current="page">{s.name}</span></nav>
      <div className="mt-6 grid gap-10 lg:grid-cols-[1.25fr_0.75fr]">
        <div>
          <div className="overflow-hidden rounded-[1.75rem] border border-line bg-elevated">
            {images.length ? (
              <Img src={images[active]!} alt={`${s.name}, photo ${active + 1}`} priority sizes="(min-width:1024px) 60vw, 100vw" width={1600} height={1000} className="aspect-[16/10] w-full object-cover" />
            ) : (
              <div className="grid aspect-[16/10] place-items-center" style={{ background: 'radial-gradient(circle at 30% 20%, color-mix(in oklab, var(--brand-primary) 28%, transparent), transparent 65%), var(--color-elevated)' }}>
                <span className="font-stat text-8xl font-bold text-ink/80">{s.code}</span>
              </div>
            )}
          </div>
          {images.length > 1 && (
            <ul className="mt-3 flex gap-3 overflow-x-auto">
              {images.map((src, i) => (
                <li key={src}>
                  <button type="button" onClick={() => setActive(i)} aria-label={`Show photo ${i + 1}`} aria-pressed={i === active} className={`overflow-hidden rounded-xl border-2 ${i === active ? 'border-brand-2' : 'border-transparent'}`}>
                    <Img src={src} alt="" sizes="120px" width={120} height={75} className="h-[75px] w-[120px] object-cover" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h1 className="text-[clamp(2.25rem,5vw,3.75rem)] font-bold leading-[1.02]">{s.name}</h1>
          {live && (
            <p className="mt-4 text-sm">
              {live.state === 'FREE' ? <span className="font-semibold text-brand-3">{t('live_free')}</span> : live.state === 'IN_USE' ? <span>{t('live_in_use')}{live.freeAt ? `, ${t('live_free_at').toLowerCase()} ${fmtTime(live.freeAt, tz)}` : ''}</span> : <span className="text-muted">{t('live_maint')}</span>}
            </p>
          )}
          <p className="mt-6 font-stat text-6xl font-bold leading-none">{inr(hourFrom(sitePriceList(d.site)))}<span className="ml-2 font-body text-base font-normal text-muted">{t('per_hour')}</span></p>
          <p className="mt-2 text-sm text-muted">For 1 person; 30-minute and group prices are on the price list. <a className="text-brand-2 underline underline-offset-2 hover:no-underline" href="/pricing">See pricing</a></p>
          <dl className="mt-8 divide-y divide-line border-y border-line text-sm">
            {specs.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-3"><dt className="text-muted">{k}</dt><dd className="text-right">{v}</dd></div>)}
          </dl>
          {s.features && s.features.length > 0 && <ul className="mt-6 flex flex-wrap gap-2">{s.features.map((f) => <li key={f} className="rounded-full border border-line px-3 py-1 text-xs">{FEATURE_LABEL(f)}</li>)}</ul>}
        </div>
      </div>

      <section aria-labelledby="book-title" className="mt-16 rounded-[1.75rem] border border-line bg-bg-2 p-6 md:p-8">
        <h2 id="book-title" className="mb-5 text-2xl font-bold">{t('book_title')}</h2>
        <QuickBook branches={branch} rules={d.site.tenant.booking} consoles={[s.consoleType]} today={d.today} nowMinute={d.nowMinute} initial={{ consoleType: s.consoleType, players: 1 }} />
      </section>

      {s.games.length > 0 && (
        <section aria-labelledby="games-title" className="mt-16">
          <h2 id="games-title" className="text-3xl font-bold">Installed games</h2>
          <ul className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {s.games.map((g) => <li key={g.id}><GameCard g={{ ...g, supportedConsoles: [s.consoleType], description: null, minPlayers: 1, maxPlayers: 1, isMultiplayer: false, isFeatured: false } as Game} /></li>)}
          </ul>
        </section>
      )}
    </main>
  );
}

import { useData } from 'vike-react/useData';
import { BookingSteps } from '../../src/components/BookingSteps.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { WaitlistJoin } from '../../src/components/WaitlistJoin.js';
import { useT } from '../../src/lib/i18n.js';
import { themeKey, themePosterUrl, themeVideoUrl } from '../../src/lib/theme-video.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const r = d.result;
  const heroKey = d.game ? themeKey(d.game) : null;
  return (
    <main id="main" className="bk-page">
      <Meta title={t('nav_book')} description={`Check live station availability at ${d.site.tenant.name} and reserve your slot.`} jsonLd={[breadcrumb(d.origin, [[t('nav_book'), '/book']])]} />

      {/* Hero: the chosen game's clip glows behind the title. */}
      <header className="bk-hero">
        {(d.gameClip || heroKey) && <video className="bk-hero-bg" src={d.gameClip ?? themeVideoUrl(heroKey!)} poster={heroKey ? themePosterUrl(heroKey) : undefined} autoPlay muted loop playsInline aria-hidden="true" />}
        <div className="bk-hero-inner mx-auto max-w-7xl px-5 md:px-8">
          <p className="bk-kicker">● {d.site.tenant.name}</p>
          <h1 className="bk-title">{t('book_hero')}</h1>
          <p className="bk-sub">{d.game ? `${d.game} · ` : ''}{t('book_hero_sub')}</p>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <div className="bk-panel">
          <BookingSteps
            key={JSON.stringify(d.query) + (d.game ?? '') + (d.setup ?? '')}
            branches={d.branches}
            rules={d.site.tenant.booking}
            stations={d.stations}
            today={d.today}
            nowMinute={d.nowMinute}
            initial={{ date: d.query.date, ...(d.query.startMinute >= 0 ? { startMinute: d.query.startMinute } : {}), ...(d.query.durationMinutes ? { durationMinutes: d.query.durationMinutes } : {}), players: d.query.players, ...(d.game ? { game: d.game } : {}), ...(d.query.branchId ? { branchId: d.query.branchId } : {}), ...(d.query.consoleType ? { consoleType: d.query.consoleType } : {}), ...(d.setup ? { stationId: d.setup } : {}) }}
          />
        </div>
      </div>

      <section className="mx-auto max-w-7xl px-5 pb-20 pt-12 md:px-8" aria-live="polite" aria-labelledby="bk-results-title">
        {d.error && <p role="alert" className="rounded-2xl border border-danger/50 bg-danger/10 px-5 py-4">{d.error}</p>}
        {/* Free stations open Review directly from the form, so only the "nothing free / closed" case shows here. */}
        {r && r.available.length === 0 && (
          <div className="bk-empty">
            <p className="bk-empty-icon" aria-hidden>🎮</p>
            <p>{r.closed ? t('book_closed') : t('book_none')}</p>
            {!r.closed && d.query.date && (d.query.branchId ?? d.branches[0]?.id) && (
              <WaitlistJoin branchId={(d.query.branchId ?? d.branches[0]!.id) as string} consoles={d.consoles} {...(d.query.consoleType ? { consoleType: d.query.consoleType } : {})} date={d.query.date} startMinute={d.query.startMinute} durationMinutes={d.query.durationMinutes} players={d.query.players} />
            )}
          </div>
        )}
      </section>
    </main>
  );
}

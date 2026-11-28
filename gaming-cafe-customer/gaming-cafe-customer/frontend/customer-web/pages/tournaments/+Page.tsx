import { useData } from 'vike-react/useData';
import { TournamentCard } from '../../src/components/cards.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { tournamentJsonLd } from '../../src/lib/events-ld.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const tz = d.site.tenant.timezone;
  return (
    <main id="main">
      <Meta title={t('nav_tournaments')} description={`Gaming tournaments at ${d.site.tenant.name}: dates, entry fees and prizes.`} jsonLd={[breadcrumb(d.origin, [[t('nav_tournaments'), '/tournaments']]), ...d.upcoming.map((x) => tournamentJsonLd(d.origin, d.site.tenant.name, x))]} />
      <PageHeader title={t('nav_tournaments')} />
      <div className="mx-auto max-w-7xl px-5 py-12 md:px-8 md:py-16">
        <h2 className="sr-only">Upcoming tournaments</h2>
        {d.upcoming.length ? <div className="grid gap-6 lg:grid-cols-2">{d.upcoming.map((x) => <TournamentCard key={x.id} x={x} timeZone={tz} />)}</div> : <Empty>No tournaments are scheduled right now.</Empty>}
        {d.past.length > 0 && (
          <section aria-labelledby="past-title" className="mt-20">
            <h2 id="past-title" className="mb-8 text-2xl font-bold">Recent results</h2>
            <div className="grid gap-6 opacity-80 lg:grid-cols-2">{d.past.map((x) => <TournamentCard key={x.id} x={x} timeZone={tz} />)}</div>
          </section>
        )}
      </div>
    </main>
  );
}

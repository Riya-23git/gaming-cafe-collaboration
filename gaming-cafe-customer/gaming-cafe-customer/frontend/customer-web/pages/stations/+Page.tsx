import { useData } from 'vike-react/useData';
import { FilterChips } from '../../src/components/blocks.js';
import { StationCard } from '../../src/components/cards.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { consoleLabel } from '../../src/lib/format.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const live = Object.fromEntries(d.live.stations.map((s) => [s.id, s.state]));
  const free = d.live.stations.filter((s) => s.state === 'FREE').length;
  return (
    <main id="main" className="stations-page">
      <Meta title={t('nav_stations')} description={`${d.stations.length} gaming stations at ${d.site.tenant.name}: ${d.consoles.map(consoleLabel).join(', ')}. See live availability and hourly rates.`} jsonLd={[breadcrumb(d.origin, [[t('nav_stations'), '/stations']])]} />
      <PageHeader title={t('nav_stations')} intro={<><span className="font-stat text-2xl font-bold text-brand-3">{free}</span> {t('live_free_count')}, {d.live.stations.length} in total.</>}>
        {d.consoles.length > 1 && <div className="mt-8"><FilterChips base="/stations" param="console" current={d.console} options={d.consoles.map((c) => [c, consoleLabel(c)])} /></div>}
      </PageHeader>
      <div className="stations-list mx-auto max-w-7xl px-5 pb-14 pt-6 md:px-8 md:pb-20 md:pt-8">
        <h2 className="sr-only">All stations</h2>
        {d.stations.length ? (
          <ul className="stations-grid">
            {d.stations.map((s, i) => <li key={s.id}><StationCard s={s} live={live[s.id]} priority={i < 2} /></li>)}
          </ul>
        ) : (
          <Empty>No stations match this filter yet.</Empty>
        )}
      </div>
    </main>
  );
}

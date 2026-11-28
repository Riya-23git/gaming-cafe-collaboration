import { useData } from 'vike-react/useData';
import { GameCard, genreLabel } from '../../src/components/cards.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { consoleLabel } from '../../src/lib/format.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const field = 'rounded-xl border border-line bg-bg/70 px-3 py-3 text-sm outline-none focus:border-brand-2';
  return (
    <main id="main">
      <Meta title={t('nav_games')} description={`Games you can play at ${d.site.tenant.name}: ${d.games.slice(0, 6).map((g) => g.title).join(', ')} and more.`} jsonLd={[breadcrumb(d.origin, [[t('nav_games'), '/games']])]} />
      <PageHeader title={t('nav_games')}>
        <form action="/games" method="get" role="search" className="mt-8 grid gap-3 sm:grid-cols-[1fr_auto_auto_auto]">
          <label className="sr-only" htmlFor="g-q">Search games</label>
          <input id="g-q" name="q" type="search" defaultValue={d.q} placeholder="Search by title" className={field} />
          <label className="sr-only" htmlFor="g-genre">Genre</label>
          <select id="g-genre" name="genre" defaultValue={d.genre ?? ''} className={field}>
            <option value="">All genres</option>
            {d.genres.map((g) => <option key={g} value={g}>{genreLabel(g)}</option>)}
          </select>
          <label className="sr-only" htmlFor="g-console">{t('book_console')}</label>
          <select id="g-console" name="console" defaultValue={d.console ?? ''} className={field}>
            <option value="">All consoles</option>
            {d.consoles.map((c) => <option key={c} value={c}>{consoleLabel(c)}</option>)}
          </select>
          <button className="rounded-xl bg-brand-action px-6 py-3 text-sm font-semibold text-on-brand">Search</button>
        </form>
      </PageHeader>
      <div className="mx-auto max-w-7xl px-5 py-12 md:px-8 md:py-16">
        <h2 className="sr-only">Games</h2>
        <p className="mb-6 text-sm text-muted" aria-live="polite">{d.games.length} game{d.games.length === 1 ? '' : 's'}</p>
        {d.games.length ? (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
            {d.games.map((g) => <li key={g.id}><GameCard g={g} /></li>)}
          </ul>
        ) : (
          <Empty>No games match. <a className="text-brand-2 underline" href="/games">Clear filters</a></Empty>
        )}
      </div>
    </main>
  );
}

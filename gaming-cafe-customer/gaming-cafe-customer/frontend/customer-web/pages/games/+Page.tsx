import { useData } from 'vike-react/useData';
import { GamesSection } from '../../src/components/GamesSection.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

/**
 * Games page (the navbar's Games link): only the games section, the same one as on the home page (game tiles + the
 * "Right Now" live board). The header and footer come from the layout.
 */
export default function Page() {
  const d = useData<Data>();
  const t = useT();
  return (
    <main id="main" className="pt-20 md:pt-24">
      <Meta
        title={t('nav_games')}
        description={`Games you can play at ${d.site.tenant.name}: ${d.games.slice(0, 6).map((g) => g.title).join(', ')} and more.`}
        jsonLd={[breadcrumb(d.origin, [[t('nav_games'), '/games']])]}
      />
      <GamesSection games={d.games} stations={d.stations} live={d.live} timeZone={d.site.tenant.timezone} />
    </main>
  );
}

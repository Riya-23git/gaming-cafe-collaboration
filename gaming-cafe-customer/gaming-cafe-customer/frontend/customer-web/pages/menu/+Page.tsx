import { useData } from 'vike-react/useData';
import { MenuCarousel } from '../../src/components/MenuCarousel.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { NeonHero } from '../../src/components/NeonHero.js';
import { Empty } from '../../src/components/Section.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  return (
    <main id="main" className="mn-page">
      <Meta title={t('nav_menu')} description={`Snacks and drinks at ${d.site.tenant.name}, served to your station: ${d.menu.flatMap((c) => c.menuItems).slice(0, 6).map((i) => i.name).join(', ')}.`} jsonLd={[breadcrumb(d.origin, [[t('nav_menu'), '/menu']])]} />
      <NeonHero kicker={d.site.tenant.name} title={t('nav_menu')} video="gta" intro={t('mn_intro')} />
      {d.menu.length ? (
        <div className="mn-carousel"><MenuCarousel cats={d.menu} /></div>
      ) : (
        <div className="mx-auto max-w-7xl px-5 py-12 md:px-8"><Empty>The menu hasn't been published yet.</Empty></div>
      )}
    </main>
  );
}

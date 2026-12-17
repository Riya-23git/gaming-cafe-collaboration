import { useData } from 'vike-react/useData';
import { GamePassBlock } from '../../src/components/blocks.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { useT } from '../../src/lib/i18n.js';
import { onlyPasses } from '../../src/lib/types.js';
import type { Data } from './+data.js';

/** "Offers" in the navbar: the game passes on show (picture, ticket, Use game pass), lined up under the heading. */
export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const passes = onlyPasses(d.memberships);
  return (
    <main id="main">
      <Meta title={t('nav_offers')} description={`The newest game pass offer at ${d.site.tenant.name}.`} jsonLd={[breadcrumb(d.origin, [[t('nav_offers'), '/new-offer']])]} />
      <PageHeader
        compact
        title={t('nav_offers')}
        intro={passes.length > 0 ? <>Get your game pass at the cafe counter. Tap <b className="text-[#ffd166]">Use game pass</b>, leave your name and number, and we will call you.</> : undefined}
      />
      <div className="mx-auto max-w-7xl px-5 pb-16 pt-5 md:px-8 md:pt-6">
        {passes.length > 0 ? (
          <section aria-label="Game pass offers" className="new-offer">
            <GamePassBlock passes={passes} />
          </section>
        ) : (
          <Empty>No new offer right now. Please check back soon.</Empty>
        )}
      </div>
    </main>
  );
}

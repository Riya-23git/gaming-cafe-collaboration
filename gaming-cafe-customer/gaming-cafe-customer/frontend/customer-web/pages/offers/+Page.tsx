import { useData } from 'vike-react/useData';
import { GamePassBlock, MembershipsBlock, OffersBlock } from '../../src/components/blocks.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { useT } from '../../src/lib/i18n.js';
import { onlyMemberships, onlyPasses, type OffersContent } from '../../src/lib/types.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const offers = (d.site.content.offers as OffersContent | undefined)?.items ?? [];
  const passes = onlyPasses(d.memberships);
  const memberships = onlyMemberships(d.memberships);
  return (
    <main id="main">
      <Meta title={t('nav_offers')} description={`Current offers and memberships at ${d.site.tenant.name}.`} jsonLd={[breadcrumb(d.origin, [[t('nav_offers'), '/offers']])]} />
      <PageHeader title={t('nav_offers')} />
      <div className="mx-auto max-w-7xl space-y-24 px-5 py-12 md:px-8 md:py-16">
        {passes.length > 0 && (
          <section aria-labelledby="gp-title">
            <h2 id="gp-title" className="mb-10 text-[clamp(2rem,4.2vw,3.25rem)] font-bold">Game pass</h2>
            <GamePassBlock passes={passes} />
          </section>
        )}
        {offers.length > 0 && <h2 className="sr-only">Current offers</h2>}
        {offers.length > 0 && <OffersBlock offers={{ items: offers }} />}
        {memberships.length > 0 && (
          <section aria-labelledby="m-title">
            <h2 id="m-title" className="mb-10 text-[clamp(2rem,4.2vw,3.25rem)] font-bold">Memberships</h2>
            <MembershipsBlock plans={memberships} />
          </section>
        )}
        {!offers.length && !d.memberships.length && <Empty>No offers are running right now.</Empty>}
      </div>
    </main>
  );
}

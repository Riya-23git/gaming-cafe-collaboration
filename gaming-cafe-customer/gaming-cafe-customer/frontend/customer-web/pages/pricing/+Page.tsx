import { useData } from 'vike-react/useData';
import { MembershipsBlock } from '../../src/components/blocks.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { NeonHero } from '../../src/components/NeonHero.js';
import { PriceList } from '../../src/components/PriceList.js';
import { consoleLabel, inr } from '../../src/lib/format.js';
import { useT } from '../../src/lib/i18n.js';
import type { PriceListContent } from '../../src/lib/types.js';
import { onlyMemberships } from '../../src/lib/types.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const cheapest = d.pricing.consoles.reduce<string | null>((m, c) => (m === null || Number(c.from) < Number(m) ? c.from : m), null);
  return (
    <main id="main" className="pr-page">
      <Meta
        title={t('nav_pricing')}
        description={`Hourly gaming rates at ${d.site.tenant.name}${cheapest ? ` from ${inr(cheapest)} per hour` : ''}: ${d.pricing.consoles.map((c) => consoleLabel(c.consoleType)).join(', ')}.`}
        jsonLd={[breadcrumb(d.origin, [[t('nav_pricing'), '/pricing']])]}
      />
      <NeonHero title={t('nav_pricing')} video="fc" intro={t('pr_intro')} />

      <div className="mx-auto max-w-7xl px-5 pb-20 md:px-8">
        <PriceList list={d.site.content.priceList as PriceListContent | undefined} logoUrl={d.site.branding?.logoUrl ?? null} cafeName={d.site.tenant.name} />

        {onlyMemberships(d.pricing.memberships).length > 0 && (
          <section aria-labelledby="m-title" className="pr-members mt-24">
            <h2 id="m-title" className="mb-10 text-[clamp(2rem,4.2vw,3.25rem)] font-bold">Memberships</h2>
            <MembershipsBlock plans={onlyMemberships(d.pricing.memberships)} />
          </section>
        )}
      </div>
    </main>
  );
}

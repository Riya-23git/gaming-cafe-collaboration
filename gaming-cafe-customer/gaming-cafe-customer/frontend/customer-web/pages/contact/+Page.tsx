import { useData } from 'vike-react/useData';
import { FaqBlock, faqJsonLd, localBusinessJsonLd } from '../../src/components/blocks.js';
import { ContactLounge } from '../../src/components/ContactLounge.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { useT } from '../../src/lib/i18n.js';
import type { FaqContent } from '../../src/lib/types.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const faq = d.site.content.faq as FaqContent | undefined;
  return (
    <main id="main" className="fl-page">
      <Meta title={t('nav_contact')} description={`Address, opening hours and contact for ${d.site.tenant.name} in ${d.branches.map((b) => b.city).join(', ')}.`} jsonLd={[breadcrumb(d.origin, [[t('nav_contact'), '/contact']]), ...localBusinessJsonLd(d.origin, d.site.tenant.name, d.branches, d.reviews), ...(faq?.items.length ? [faqJsonLd(faq)] : [])]} />
      <ContactLounge site={d.site} branches={d.branches} />
      {faq && faq.items.length > 0 && (
        <section aria-labelledby="faq-title" className="ct-faq mx-auto max-w-7xl px-5 pb-20 md:px-8">
          <h2 id="faq-title" className="mb-8 text-[clamp(2rem,4.2vw,3.25rem)] font-bold">{t('faq')}</h2>
          <FaqBlock faq={faq} />
        </section>
      )}
    </main>
  );
}

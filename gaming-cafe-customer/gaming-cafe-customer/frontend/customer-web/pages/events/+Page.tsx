import { useData } from 'vike-react/useData';
import { EventCard } from '../../src/components/cards.js';
import { EnquiryForm } from '../../src/components/EnquiryForm.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { PageHeader } from '../../src/components/Section.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  return (
    <main id="main">
      <Meta title={t('nav_events')} description={`Birthday parties, corporate team events and private bookings at ${d.site.tenant.name}.`} jsonLd={[breadcrumb(d.origin, [[t('nav_events'), '/events']])]} />
      <PageHeader title={t('nav_events')} intro="Birthdays, office team outings, college meet-ups or the whole place to yourselves." />
      <div className="mx-auto max-w-7xl px-5 py-12 md:px-8 md:py-16">
        {d.events.length > 0 && <h2 className="sr-only">Packages</h2>}
        {d.events.length > 0 && <ul className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">{d.events.map((e) => <li key={e.id}><EventCard e={e} /></li>)}</ul>}
        <section id="enquire" aria-labelledby="enq-title" className="mt-20 grid gap-10 lg:grid-cols-[0.7fr_1.3fr]">
          <div>
            <h2 id="enq-title" className="text-[clamp(2rem,4.2vw,3.25rem)] font-bold leading-[1.05]">Plan your event</h2>
            <p className="mt-4 leading-relaxed text-muted">Send the details and the team will get back with availability and a quote.</p>
          </div>
          <EnquiryForm packages={d.events} branches={d.branches} preselect={d.preselect} today={d.today} />
        </section>
      </div>
    </main>
  );
}

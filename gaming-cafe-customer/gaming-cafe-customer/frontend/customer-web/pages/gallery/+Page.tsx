import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { FilterChips } from '../../src/components/blocks.js';
import { Img } from '../../src/components/Img.js';
import { Lightbox } from '../../src/components/Lightbox.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

const CAT: Record<string, string> = { INTERIOR: 'The space', STATIONS: 'Stations', TOURNAMENTS: 'Tournaments', EVENTS: 'Events', CUSTOMERS: 'Players' };

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    const id = window.location.hash.slice(1);
    const i = d.items.findIndex((g) => g.id === id);
    if (i >= 0) setOpen(i);
  }, [d.items]);
  return (
    <main id="main">
      <Meta title={t('nav_gallery')} description={`Photos from inside ${d.site.tenant.name}.`} image={d.items[0]?.imageUrl ?? null} jsonLd={[breadcrumb(d.origin, [[t('nav_gallery'), '/gallery']])]} />
      <PageHeader title={t('nav_gallery')}>
        {d.categories.length > 1 && <div className="mt-8"><FilterChips base="/gallery" param="category" current={d.category} options={d.categories.map((c) => [c, CAT[c] ?? c])} /></div>}
      </PageHeader>
      <div className="mx-auto max-w-7xl px-5 py-12 md:px-8 md:py-16">
        {d.items.length ? (
          <ul className="columns-2 gap-3 md:columns-3 lg:columns-4 [&>li]:mb-3">
            {d.items.map((g, i) => (
              <li key={g.id} id={g.id} className="break-inside-avoid">
                <button type="button" onClick={() => setOpen(i)} className="block w-full overflow-hidden rounded-2xl" aria-label={`Open photo: ${g.altText}`}>
                  <Img src={g.imageUrl} alt={g.altText} sizes="(min-width:1024px) 25vw, 50vw" className="w-full transition-transform duration-500 hover:scale-[1.03]" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No photos in this category yet.</Empty>
        )}
      </div>
      <Lightbox items={d.items} index={open} onChange={setOpen} />
    </main>
  );
}

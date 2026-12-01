import { useData } from 'vike-react/useData';
import { FaqBlock, faqJsonLd, localBusinessJsonLd, MembershipsBlock, OffersBlock, ReviewsBlock } from '../../src/components/blocks.js';
import { EventCard, TournamentCard } from '../../src/components/cards.js';
import { ExperienceStory } from '../../src/components/ExperienceStory.js';
import { GogBookBar, GogFacilities, GogGames, GogHero, GogPricing, GogSetups, GogTitle } from '../../src/components/gog/HomeSections.js';
import { Img } from '../../src/components/Img.js';
import { Meta } from '../../src/components/Meta.js';
import { fmtDate } from '../../src/lib/format.js';
import { useT } from '../../src/lib/i18n.js';
import type { ExperienceContent, FaqContent, HeroContent, OffersContent } from '../../src/lib/types.js';
import type { Data } from './+data.js';

/**
 * Home page in the GOG black & gold design: hero + facilities → setups → pricing → facilities → games → location &
 * contact, with a sticky "Book your gaming slot" bar on phones. Content comes from the cafe's admin data.
 * Blocks that only appear when the cafe has that content (offers, tournaments, events, gallery, reviews, blog, FAQ)
 * still show between the games and the location.
 */
export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const { site } = d;
  const tz = site.tenant.timezone;
  const hero = (site.content.hero ?? {}) as HeroContent;
  const experience = site.content.experience as ExperienceContent | undefined;
  const faq = site.content.faq as FaqContent | undefined;
  const offers = site.content.offers as OffersContent | undefined;
  const heroImg = hero.media?.type === 'image' ? hero.media.url : (hero.media?.posterUrl ?? null);

  return (
    <main id="main" className="gog">
      <Meta image={heroImg} jsonLd={[...localBusinessJsonLd(d.origin, site.tenant.name, d.branches, d.reviews, heroImg), ...(faq?.items.length ? [faqJsonLd(faq)] : [])]} />

      <GogHero hero={hero} cafeName={site.tenant.name} setups={d.stations.length} />
      <GogSetups stations={d.stations} games={d.games} />
      <GogPricing data={d.pricing} />
      <GogFacilities />
      <GogGames games={d.games} stations={d.stations} />

      {experience && experience.items.length > 0 && <ExperienceStory items={experience.items} title={d.locale === 'ta' ? 'அனுபவம்' : `Inside ${site.tenant.name}`} />}

      {((offers?.items.length ?? 0) > 0 || d.pricing.memberships.length > 0) && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="offers-title" id="offers">
          <GogTitle id="offers-title" action={<a href="/offers" className="gog-link">{t('view_all')}</a>}>{t('nav_offers')}</GogTitle>
          {offers && offers.items.length > 0 && <OffersBlock offers={{ items: offers.items.slice(0, 3) }} />}
          {d.pricing.memberships.length > 0 && <div className={offers?.items.length ? 'mt-12' : ''}><MembershipsBlock plans={d.pricing.memberships.slice(0, 3)} /></div>}
        </section>
      )}

      {d.tournaments.length > 0 && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="tournaments-title" id="tournaments">
          <GogTitle id="tournaments-title" action={<a href="/tournaments" className="gog-link">{t('view_all')}</a>}>{t('nav_tournaments')}</GogTitle>
          <div className="grid gap-6 lg:grid-cols-2">{d.tournaments.map((x) => <TournamentCard key={x.id} x={x} timeZone={tz} />)}</div>
        </section>
      )}

      {d.events.length > 0 && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="events-title" id="events">
          <GogTitle id="events-title" action={<a href="/events" className="gog-link">{t('view_all')}</a>}>{t('nav_events')}</GogTitle>
          <ul className="grid gap-5 md:grid-cols-3">{d.events.map((e) => <li key={e.id}><EventCard e={e} /></li>)}</ul>
        </section>
      )}

      {d.gallery.length > 0 && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="gallery-title" id="gallery">
          <GogTitle id="gallery-title" action={<a href="/gallery" className="gog-link">{t('view_all')}</a>}>{t('nav_gallery')}</GogTitle>
          <ul className="grid auto-rows-[10rem] grid-cols-2 gap-3 md:auto-rows-[13rem] md:grid-cols-4">
            {d.gallery.map((g, i) => (
              <li key={g.id} className={`gog-card overflow-hidden ${i === 0 ? 'col-span-2 row-span-2' : ''}`}>
                <a href={`/gallery#${g.id}`} className="block h-full">
                  <Img src={g.imageUrl} alt={g.altText} sizes={i === 0 ? '(min-width:768px) 50vw, 100vw' : '(min-width:768px) 25vw, 50vw'} className="h-full w-full object-cover transition-transform duration-700 hover:scale-105" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.reviews.count > 0 && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="reviews-title" id="reviews">
          <GogTitle id="reviews-title">{t('reviews')}</GogTitle>
          <ReviewsBlock data={d.reviews} timeZone={tz} />
        </section>
      )}

      {d.blog.length > 0 && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="blog-title" id="blog">
          <GogTitle id="blog-title" action={<a href="/blog" className="gog-link">{t('view_all')}</a>}>{t('nav_blog')}</GogTitle>
          <ul className="grid gap-8 md:grid-cols-3">
            {d.blog.map((p) => (
              <li key={p.id}>
                <a href={`/blog/${p.slug}`} className="group block">
                  {p.coverImageUrl && <Img src={p.coverImageUrl} alt="" sizes="(min-width:768px) 33vw, 100vw" width={960} height={540} className="aspect-[16/9] w-full rounded-2xl object-cover" />}
                  <p className="mt-4 text-sm text-muted"><time dateTime={p.publishedAt}>{fmtDate(p.publishedAt, tz)}</time>{p.category ? `, ${p.category}` : ''}</p>
                  <h3 className="mt-1 text-xl font-semibold group-hover:text-[color:var(--gog-gold)]">{p.title}</h3>
                  {p.excerpt && <p className="mt-2 line-clamp-2 text-muted">{p.excerpt}</p>}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}


      {faq && faq.items.length > 0 && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="faq-title" id="faq">
          <GogTitle id="faq-title">{t('faq')}</GogTitle>
          <FaqBlock faq={faq} />
        </section>
      )}

      <GogBookBar />
    </main>
  );
}

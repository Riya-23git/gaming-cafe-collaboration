import { useData } from 'vike-react/useData';
import { FaqBlock, faqJsonLd, GamePassBlock, localBusinessJsonLd, MembershipsBlock, OffersBlock, ReviewsBlock } from '../../src/components/blocks.js';
import { onlyMemberships, onlyPasses } from '../../src/lib/types.js';
import { GamePassPopup } from '../../src/components/GamePassPopup.js';
import { EventCard, TournamentCard } from '../../src/components/cards.js';
import { ExperienceStory } from '../../src/components/ExperienceStory.js';
import { GogBookBar, GogGames, GogHero, GogPricing, GogSetups, GogTitle } from '../../src/components/gog/HomeSections.js';
import { Arena3D, Ribbons3D } from '../../src/components/gog/Arena3D.js';
import { GameWorld, type WorldStation } from '../../src/components/gog/GameWorld.js';
import { GoldScene3D } from '../../src/components/gog/GoldScene3D.js';
import { Img } from '../../src/components/Img.js';
import { Meta } from '../../src/components/Meta.js';
import { consoleLabel, fmtDate, inr } from '../../src/lib/format.js';
import { themeKey, themePosterUrl, themeVideoUrl } from '../../src/lib/theme-video.js';
import { useT } from '../../src/lib/i18n.js';
import type { ExperienceContent, FacilitiesContent, FaqContent, HeroContent, OffersContent, PriceListContent } from '../../src/lib/types.js';
import type { Data } from './+data.js';
import { hourFrom, sitePriceList } from '../../src/lib/price-list.js';

/**
 * Home page in the GOG black & gold design: hero + facility chips → popular games → setups → pricing,
 * with a sticky "Book your gaming slot" bar on phones. Content comes from the cafe's admin data.
 * Blocks that only appear when the cafe has that content (offers, tournaments, events, gallery, reviews, blog, FAQ)
 * show after the pricing.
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
  // Words for the 3D ribbons and captions for the arena, all from the cafe's own stations and games.
  const consoles = [...new Set(d.stations.map((s) => consoleLabel(s.consoleType)))];
  const ribbonWords = [...consoles, ...d.games.slice(0, 6).map((g) => g.title), 'Book now'];
  const arenaCaptions = [
    ...(consoles.length ? [{ kicker: 'Next-gen setups', title: consoles.join(' · ') }] : []),
    ...(d.games.length ? [{ kicker: 'Your favourite titles', title: d.games.slice(0, 3).map((g) => g.title).join(' · ') }] : []),
    { kicker: 'Ready when you are', title: 'Book in seconds. Play for hours.' },
  ];
  // 3D game world: one pod per station (its own photo, or the matching game clip / poster).
  const worldStations: WorldStation[] = d.stations.slice(0, 8).map((s) => {
    const own = themeKey(s.name);
    const k = own ?? d.games.map((g) => themeKey(g.title)).find(Boolean) ?? null;
    // pod monitor: the station's video uploaded in the admin, else the bundled clip for its game
    const video = s.videoUrl ?? (own ? themeVideoUrl(own) : null);
    return { id: s.id, name: s.name, console: consoleLabel(s.consoleType), price: inr(hourFrom(sitePriceList(d.site))), video, poster: s.images?.[0] ?? (k ? themePosterUrl(k) : '/images/default-station.webp') };
  });
  const worldMenu = [
    { label: 'Stations', href: '/stations' },
    ...(d.games.length ? [{ label: 'Games', href: '/games' }] : []),
    { label: 'Pricing', href: '/pricing' },
    ...(onlyPasses(d.pricing.memberships).length ? [{ label: 'New offer', href: '/new-offer' }] : []),
    { label: 'Contact', href: '/contact' },
  ];
  const heroImg = hero.media?.type === 'image' ? hero.media.url : (hero.media?.posterUrl ?? null);

  return (
    <GameWorld stations={worldStations} eyebrow={site.tenant.name} ctaTitle="Your seat is ready" menu={worldMenu}>
    <main id="main" className="gog">
      <Meta image={heroImg} jsonLd={[...localBusinessJsonLd(d.origin, site.tenant.name, d.branches, d.reviews, heroImg), ...(faq?.items.length ? [faqJsonLd(faq)] : [])]} />

      <GamePassPopup passes={onlyPasses(d.pricing.memberships)} />
      <GogHero hero={hero} facilities={site.content.facilities as FacilitiesContent | undefined} cafeName={site.tenant.name} />
      {/* Fixed WebGL layer: above the hero video, below every section's content (see "3D layer" in styles.css). */}
      <GoldScene3D />
      <Ribbons3D words={ribbonWords} />
      <GogGames games={d.games} stations={d.stations} />
      <Arena3D captions={arenaCaptions} />
      <GogSetups stations={d.stations} games={d.games} />
      <GogPricing list={d.site.content.priceList as PriceListContent | undefined} cafeName={d.site.tenant.name} />

      {experience && experience.items.length > 0 && <ExperienceStory items={experience.items} title={d.locale === 'ta' ? 'அனுபவம்' : `Inside ${site.tenant.name}`} />}

      {((offers?.items.length ?? 0) > 0 || d.pricing.memberships.length > 0) && (
        <section className="gog-section gog-wrap reveal" aria-labelledby="offers-title" id="offers">
          <GogTitle id="offers-title" action={<a href="/offers" className="gog-link">{t('view_all')}</a>}>{t('nav_offers')}</GogTitle>
          {onlyPasses(d.pricing.memberships).length > 0 && <GamePassBlock passes={onlyPasses(d.pricing.memberships).slice(0, 3)} />}
          {offers && offers.items.length > 0 && <div className={onlyPasses(d.pricing.memberships).length ? 'mt-12' : ''}><OffersBlock offers={{ items: offers.items.slice(0, 3) }} /></div>}
          {onlyMemberships(d.pricing.memberships).length > 0 && <div className="mt-12"><MembershipsBlock plans={onlyMemberships(d.pricing.memberships).slice(0, 3)} /></div>}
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
    </GameWorld>
  );
}

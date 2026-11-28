import { useEffect, useRef } from 'react';
import { useData } from 'vike-react/useData';
import { GradTitle } from '../../src/components/GradTitle.js';
import { ContactLounge } from '../../src/components/ContactLounge.js';
import { MenuCarousel } from '../../src/components/MenuCarousel.js';
import { FaqBlock, faqJsonLd, localBusinessJsonLd, MembershipsBlock, OffersBlock, ReviewsBlock, StatsRow } from '../../src/components/blocks.js';
import { EventCard, TournamentCard } from '../../src/components/cards.js';
import { ExperienceStory } from '../../src/components/ExperienceStory.js';
import { HeroStreaks } from '../../src/components/HeroStreaks.js';
import { Img } from '../../src/components/Img.js';
import { LiveBoard } from '../../src/components/LiveBoard.js';
import { Meta } from '../../src/components/Meta.js';
import { PricingNeon } from '../../src/components/PricingNeon.js';
import { QuickBook } from '../../src/components/QuickBook.js';
import { Section } from '../../src/components/Section.js';
import { fmtDate } from '../../src/lib/format.js';
import { useT } from '../../src/lib/i18n.js';
import type { ConsoleType, ExperienceContent, FaqContent, HeroContent, OffersContent, StatsContent } from '../../src/lib/types.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const { site } = d;
  const tz = site.tenant.timezone;
  const hero = (site.content.hero ?? {}) as HeroContent;
  const stats = site.content.stats as StatsContent | undefined;
  const experience = site.content.experience as ExperienceContent | undefined;
  const faq = site.content.faq as FaqContent | undefined;
  const offers = site.content.offers as OffersContent | undefined;
  const consoles = [...new Set(d.stations.map((s) => s.consoleType))] as ConsoleType[];
  const primary = hero.primaryCta ?? { label: t('nav_book'), href: '/book' };
  const secondary = hero.secondaryCta ?? { label: t('nav_stations'), href: '/stations' };
  const headline = splitHeadline(hero.headline ?? site.tenant.name);
  const heroImg = hero.media?.type === 'image' ? hero.media.url : (hero.media?.posterUrl ?? null);

  return (
    <main id="main">
      <Meta image={heroImg} jsonLd={[...localBusinessJsonLd(d.origin, site.tenant.name, d.branches, d.reviews, heroImg), ...(faq?.items.length ? [faqJsonLd(faq)] : [])]} />

      {/* Hero: the cafe's live station board is the centrepiece. */}
      <section className="hero-shade relative isolate overflow-hidden" aria-labelledby="hero-title">
        <HeroStreaks />
        {hero.media?.url && <HeroMedia media={hero.media} />}
        <div className="relative mx-auto grid max-w-7xl gap-12 px-5 pb-16 pt-28 md:px-8 md:pt-36 lg:min-h-[92dvh] lg:grid-cols-[1.15fr_0.85fr] lg:items-center lg:gap-16 lg:pb-24">
          {/* With a hero video the copy is visually hidden (kept for SEO / screen readers) and the buttons sit centred
              under the video; without a video this is the normal text hero. See .hero-body rules in styles.css. */}
          <div className="hero-body">
            <div className="hero-copy">
            {hero.eyebrow && <p className="hero-line hero-badge mb-6">{hero.eyebrow}</p>}
            <h1 id="hero-title" className="hero-line hero-title text-[clamp(2.75rem,7vw,6rem)] font-bold leading-[0.95] tracking-[-0.04em]" style={{ animationDelay: '80ms' }}>
              {headline.a && <span className="ht-a block">{headline.a} </span>}
              <span className="ht-b">{headline.b}</span>
            </h1>
            {hero.subheadline && (
              <p className="hero-line mt-7 max-w-xl text-lg leading-relaxed text-muted md:text-xl" style={{ animationDelay: '200ms' }}>
                {hero.subheadline}
              </p>
            )}
            </div>
            <div className="hero-cta hero-line mt-10 flex flex-wrap gap-3" style={{ animationDelay: '320ms' }}>
              <a href={primary.href} className="rounded-full bg-brand-action px-7 py-3.5 font-semibold text-on-brand shadow-glow transition-transform hover:-translate-y-0.5">{primary.label}</a>
              <a href={secondary.href} className="btn-outline rounded-full border bg-black/40 px-7 py-3.5 font-semibold backdrop-blur transition-colors">{secondary.label}</a>
            </div>
          </div>
        </div>
      </section>

      <IntroSection d={d} primary={primary} secondary={secondary} />

      {d.games.length > 0 && (
        <Section id="games" title={t('nav_games')} more={{ href: '/games', label: t('view_all') }} gradTitle>
          {/* Bento: first game large on the left, the next four in a 2x2 grid; each tile is tagged with the game name and
              jumps to that game's card in Right Now below (Book now there opens booking).
              Image: the game's cover, else the photo of the station with the same name. */}
          <ul className="games-bento">
            {d.games.slice(0, 5).map((g, i) => {
              const same = (name: string) => name.trim().toLowerCase() === g.title.trim().toLowerCase();
              const img = g.coverImageUrl ?? d.stations.find((s) => same(s.name))?.images?.[0] ?? null;
              const live = d.live.stations.find((s) => same(s.name));
              return (
                <li key={g.id} className={i === 0 ? 'games-bento-big' : ''}>
                  <a href={live ? `#rn-${live.id}` : '#right-now'} className="games-bento-tile" aria-label={`${g.title}: see if it is free right now`}>
                    {img ? <Img src={img} alt={`${g.title}`} sizes={i === 0 ? '(min-width:768px) 50vw, 100vw' : '(min-width:768px) 25vw, 50vw'} className="h-full w-full object-cover" /> : <span aria-hidden className="games-bento-fallback" />}
                    <span className="games-bento-tag">{g.title}</span>
                  </a>
                </li>
              );
            })}
          </ul>
          {/* Right Now (live board) sits inside the games section, right under the bento. */}
          {d.live.stations.length > 0 && (
            <div id="right-now" className="live-strip live-in-games relative z-10 mt-14">
              <LiveBoard initial={d.live} timeZone={tz} />
            </div>
          )}
        </Section>
      )}

      {/* No games listed: the live board still shows on its own. */}
      {d.games.length === 0 && d.live.stations.length > 0 && (
        <div id="right-now" className="live-strip relative z-10 mx-auto max-w-7xl px-5 pb-12 pt-4 md:px-8">
          <LiveBoard initial={d.live} timeZone={tz} />
        </div>
      )}

      {d.stations.length > 0 && (
        <div id="booking" className="relative z-10 mx-auto max-w-7xl px-5 pt-12 md:px-8 md:pt-16">
          <div className="sec-head-center mb-10"><GradTitle text={t('nav_booking')} /></div>
          <div className="qb-card glass rounded-[1.75rem] border border-line bg-bg-2/90 p-5 backdrop-blur-xl md:p-7">
            <div className="qb-head mb-5">
              <h2 className="qb-title">{t('book_title')}</h2>
              <p className="qb-sub">{t('qb_sub')}</p>
            </div>
            <QuickBook branches={d.branches} rules={site.tenant.booking} consoles={consoles} games={d.games.map((g) => g.title)} today={d.today} nowMinute={d.nowMinute} />
          </div>
        </div>
      )}

      {stats && stats.items.length > 0 && (
        <div className="mx-auto max-w-7xl px-5 pt-20 md:px-8">
          <StatsRow stats={stats} />
        </div>
      )}

      {experience && experience.items.length > 0 && <ExperienceStory items={experience.items} title={d.locale === 'ta' ? 'அனுபவம்' : `Inside ${site.tenant.name}`} />}

      {d.pricing.consoles.length > 0 && (
        <Section id="pricing" title={t('nav_pricing')} more={{ href: '/pricing', label: t('view_all') }} gradTitle>
          <PricingNeon data={d.pricing} />
        </Section>
      )}

      {((offers?.items.length ?? 0) > 0 || d.pricing.memberships.length > 0) && (
        <Section id="offers" title={t('nav_offers')} more={{ href: '/offers', label: t('view_all') }}>
          {offers && offers.items.length > 0 && <OffersBlock offers={{ items: offers.items.slice(0, 3) }} />}
          {d.pricing.memberships.length > 0 && <div className={offers?.items.length ? 'mt-12' : ''}><MembershipsBlock plans={d.pricing.memberships.slice(0, 3)} /></div>}
        </Section>
      )}

      {d.tournaments.length > 0 && (
        <Section id="tournaments" title={t('nav_tournaments')} more={{ href: '/tournaments', label: t('view_all') }}>
          <div className="grid gap-6 lg:grid-cols-2">{d.tournaments.map((x) => <TournamentCard key={x.id} x={x} timeZone={tz} />)}</div>
        </Section>
      )}

      {d.menu.length > 0 && (
        <div id="menu">
          <MenuCarousel cats={d.menu} linkTo="/menu" variant="carousel" />
        </div>
      )}

      {d.events.length > 0 && (
        <Section id="events" title={t('nav_events')} more={{ href: '/events', label: t('view_all') }}>
          <ul className="grid gap-5 md:grid-cols-3">{d.events.map((e) => <li key={e.id}><EventCard e={e} /></li>)}</ul>
        </Section>
      )}

      {d.gallery.length > 0 && (
        <Section id="gallery" title={t('nav_gallery')} more={{ href: '/gallery', label: t('view_all') }}>
          <ul className="grid auto-rows-[10rem] grid-cols-2 gap-3 md:auto-rows-[13rem] md:grid-cols-4">
            {d.gallery.map((g, i) => (
              <li key={g.id} className={`overflow-hidden rounded-2xl bg-elevated ${i === 0 ? 'col-span-2 row-span-2' : ''}`}>
                <a href={`/gallery#${g.id}`} className="block h-full">
                  <Img src={g.imageUrl} alt={g.altText} sizes={i === 0 ? '(min-width:768px) 50vw, 100vw' : '(min-width:768px) 25vw, 50vw'} className="h-full w-full object-cover transition-transform duration-700 hover:scale-105" />
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {d.reviews.count > 0 && (
        <Section id="reviews" title={t('reviews')}>
          <ReviewsBlock data={d.reviews} timeZone={tz} />
        </Section>
      )}

      {d.blog.length > 0 && (
        <Section id="blog" title={t('nav_blog')} more={{ href: '/blog', label: t('view_all') }}>
          <ul className="grid gap-8 md:grid-cols-3">
            {d.blog.map((p) => (
              <li key={p.id}>
                <a href={`/blog/${p.slug}`} className="group block">
                  {p.coverImageUrl && <Img src={p.coverImageUrl} alt="" sizes="(min-width:768px) 33vw, 100vw" width={960} height={540} className="aspect-[16/9] w-full rounded-2xl object-cover" />}
                  <p className="mt-4 text-sm text-muted"><time dateTime={p.publishedAt}>{fmtDate(p.publishedAt, tz)}</time>{p.category ? `, ${p.category}` : ''}</p>
                  <h3 className="mt-1 text-xl font-semibold group-hover:text-brand-2">{p.title}</h3>
                  {p.excerpt && <p className="mt-2 line-clamp-2 text-muted">{p.excerpt}</p>}
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {d.branches.length > 0 && (
        <div id="visit" className="fl-page fl-home">
          <ContactLounge site={site} branches={d.branches} as="h2" />
        </div>
      )}

      {faq && faq.items.length > 0 && (
        <Section id="faq" title={t('faq')}>
          <FaqBlock faq={faq} />
        </Section>
      )}
    </main>
  );
}

/** Headline split for the two-tone look: the first half of the words in white, the rest in the red gradient. */
function splitHeadline(text: string): { a: string; b: string } {
  const words = text.trim().split(/\s+/);
  if (words.length < 2) return { a: '', b: text };
  const cut = Math.floor(words.length / 2);
  return { a: words.slice(0, cut).join(' '), b: words.slice(cut).join(' ') };
}

function HeroMedia({ media }: { media: NonNullable<HeroContent['media']> }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) video.current?.pause();
  }, []);
  return (
    <div aria-hidden={!media.alt} className="absolute inset-0 -z-10">
      {media.type === 'video' ? (
        <video ref={video} className="h-full w-full object-cover opacity-45" src={media.url!} poster={media.posterUrl ?? undefined} autoPlay muted loop playsInline preload="metadata" aria-label={media.alt || undefined} />
      ) : (
        <Img src={media.url!} alt={media.alt} priority sizes="100vw" className="h-full w-full object-cover opacity-45" />
      )}
      <div className="absolute inset-0 bg-[linear-gradient(90deg,var(--color-bg)_15%,color-mix(in_oklab,var(--color-bg)_70%,transparent)_55%,color-mix(in_oklab,var(--color-bg)_40%,transparent)),linear-gradient(0deg,var(--color-bg),transparent_40%)]" />
    </div>
  );
}

/** Intro under the hero video: arena headline, address, three actions, four quick stats and a framed photo. */
/** Split text into user-visible characters, so Tamil letters (base + vowel sign / virama) are never broken apart. */
function graphemes(text: string): string[] {
  const Seg = (Intl as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  return Seg ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(text), (x) => x.segment) : Array.from(text);
}

function IntroSection({ d, primary, secondary }: { d: Data; primary: { label: string; href: string }; secondary: { label: string; href: string } }) {
  const t = useT();
  const photo = d.stations.find((s) => s.images?.[0])?.images?.[0] ?? null;
  // 1-hour slots the cafe offers today: each branch's opening hours today x the stations in that branch.
  const dayKey = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${d.today}T00:00:00Z`).getUTCDay()]!;
  const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const slotsToday = d.branches.reduce((sum, b) => {
    const hours = (b.openingHours?.[dayKey] ?? []).reduce((h, iv) => h + Math.max(0, Math.floor(((toMin(iv.close) || 1440) - toMin(iv.open)) / 60)), 0);
    return sum + hours * d.stations.filter((s) => s.branchId === b.id).length;
  }, 0);
  const stats: [string, string][] = [
    [String(d.games.length || '—'), t('stat_games')],
    [d.menu.length ? t('stat_snacks') : t('stat_chill'), d.menu.length ? t('stat_snacks_l') : t('stat_chill_l')],
    [slotsToday ? String(slotsToday) : t('stat_open'), slotsToday ? t('stat_slots') : t('stat_book')],
  ];
  // "START GAMES" types in only when the line scrolls into view, and replays each time it comes back on screen.
  const startRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = startRef.current;
    if (!el || !('IntersectionObserver' in window)) return;
    el.classList.add('is-armed');
    const io = new IntersectionObserver(([e]) => el.classList.toggle('is-in', e!.isIntersecting), { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <section className="intro relative mx-auto max-w-7xl px-5 pb-16 pt-2 md:px-8 md:pt-4" aria-labelledby="intro-title">
      <div className="grid items-center gap-12 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16">
        <div>
          {/* Same look as the other headings (GradTitle / .gt): white first line, cyan-to-pink gradient below. */}
          <h2 id="intro-title" className="gt intro-gt">
            <span className="gt-white block">{t('intro_enter')}</span>
            <span className="block">{t('intro_gog')}</span>
            <span className="block">{t('intro_arena')}</span>
          </h2>
          {/* Arcade "START GAMES" line: types in letter by letter, then neon flicker + blinking cursor. */}
          <p ref={startRef} className="intro-start mt-7" aria-label="Start games">
            <span aria-hidden className="intro-start-play">▶</span>
            <span aria-hidden className="intro-start-text">
              {graphemes(t('intro_start')).map((c, i) => (
                <span key={i} style={{ animationDelay: `${300 + i * 85}ms` }}>{c === ' ' ? ' ' : c}</span>
              ))}
            </span>
            <span aria-hidden className="intro-start-cursor" />
          </p>
          {/* The hero's two buttons live here (the hero itself is the video); same styles and hover animation (.hero-cta). */}
          <div className="hero-cta intro-cta mt-8 flex flex-wrap gap-3">
            <a href={primary.href} className="rounded-full bg-brand-action px-7 py-3.5 font-semibold text-on-brand shadow-glow transition-transform hover:-translate-y-0.5">{primary.label}</a>
            <a href={secondary.href} className="btn-outline rounded-full border bg-black/40 px-7 py-3.5 font-semibold backdrop-blur transition-colors">{secondary.label}</a>
          </div>
          <dl className="mt-10 grid grid-cols-3 gap-3">
            {stats.map(([v, l]) => (
              <div key={l} className="intro-stat">
                <dt className="sr-only">{l}</dt>
                <dd className="intro-stat-v">{v}</dd>
                <dd className="intro-stat-l">{l}</dd>
              </div>
            ))}
          </dl>
        </div>
        {/* Framed gaming loop (Mixkit free licence); the station photo is only the poster frame. */}
        <div className="intro-photo">
          <video className="h-full w-full object-cover" src="/videos/intro-cyberpunk-room.mp4" poster={photo ?? undefined} autoPlay muted loop playsInline preload="metadata" aria-hidden="true" />
        </div>
      </div>
    </section>
  );
}

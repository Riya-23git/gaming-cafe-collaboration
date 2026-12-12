import type { ReactNode } from 'react';
import { consoleLabel, inr } from '../../lib/format.js';
import { themeKey, themePosterUrl } from '../../lib/theme-video.js';
import type { FacilitiesContent, Game, HeroContent, PriceListContent, Station } from '../../lib/types.js';
import { Img } from '../Img.js';
import { PriceList } from '../PriceList.js';
import { GamesCarousel3D } from './GamesCarousel3D.js';
import { IconArrow, IconGamepad } from './icons.js';
import { useHalfFrom, useHourFrom } from '../../lib/price-list.js';
import { setupSlotMinutes } from '@gcs/shared';

/**
 * Home page in the GOG black & gold design (reference: "Official website preview" + "Mobile view").
 * Every value comes from the cafe's admin data (hero content, stations, games, pricing rules, branch);
 * only the facility list (AC, Wi-Fi, snacks, seating) is fixed, as given in the design.
 */

/** Centred section title with gold rules on both sides: ——— OUR GAMING SETUPS ———. */
export function GogTitle({ id, children, sub, action }: { id: string; children: ReactNode; sub?: string; action?: ReactNode }) {
  return (
    <div className="gog-title-wrap">
      <h2 id={id} className="gog-title">
        <span aria-hidden className="gog-rule" />
        <span>{children}</span>
        <span aria-hidden className="gog-rule gog-rule-r" />
      </h2>
      {sub && <p className="gog-sub">{sub}</p>}
      {action && <div className="gog-title-action">{action}</div>}
    </div>
  );
}

/** "Enter the game. Experience the legend." → line 1 white, then the rest with its last two words in gold. */
function splitHeadline(text: string): { lead: string; mid: string; gold: string } {
  const sentences = text.trim().split(/(?<=[.!?])\s+/);
  const lead = sentences.length > 1 ? sentences[0]! : '';
  const words = (sentences.length > 1 ? sentences.slice(1).join(' ') : sentences[0]!).split(/\s+/);
  const n = Math.min(2, Math.max(1, words.length - 1));
  return { lead, mid: words.slice(0, -n).join(' '), gold: words.slice(-n).join(' ') };
}

/** Hero amenity tiles: gold icon + name, one picture each (public/images/facilities/icons/). */
const HERO_ICONS: Array<{ label: string; img: string; href?: string }> = [
  { label: 'Multiple Gaming Setups', img: 'setups', href: '/stations' },
  { label: 'Large Screen Experience', img: 'screen' },
  { label: 'Free Wi-Fi', img: 'wifi' },
  { label: 'Premium Seating', img: 'seating' },
  { label: 'Snacks Available', img: 'snacks', href: '/menu' },
  { label: 'AC Environment', img: 'ac' },
];

export function GogHero({ hero, cafeName: _cafeName }: { hero: HeroContent; facilities?: FacilitiesContent; cafeName: string }) {
  const h = splitHeadline(hero.headline || 'Enter the game. Experience the legend.');
  const media = hero.media?.url ? hero.media : null;
  return (
    <section className="gog-hero" aria-labelledby="hero-title">
      <div className="gog-hero-media" aria-hidden>
        {media?.type === 'video' ? (
          <video src={media.url!} poster={media.posterUrl ?? undefined} autoPlay muted loop playsInline preload="metadata" />
        ) : media ? (
          <Img src={media.url!} alt="" priority sizes="100vw" />
        ) : null}
      </div>
      <div className="gog-wrap gog-hero-inner">
        <div className="gog-hero-copy">
          {hero.eyebrow && <p className="gog-eyebrow">{hero.eyebrow}</p>}
          <h1 id="hero-title" className="gog-h1">
            {h.lead && <span className="gog-h1-lead">{h.lead}</span>}
            {h.mid && <span className="gog-h1-mid">{h.mid}</span>}
            <span className="gog-h1-gold">{h.gold}</span>
          </h1>
          {/* Optional: shown only when the admin sets a supporting line (Website content → Homepage hero). */}
          {hero.subheadline?.trim() && <p className="gog-hero-sub">{hero.subheadline}</p>}
        </div>
        <ul className="gog-icons" aria-label="Facilities">
          {HERO_ICONS.map((f, i) => {
            const img = <img src={`/images/facilities/icons/${f.img}.webp`} alt={f.label} width={400} height={400} loading={i < 3 ? 'eager' : 'lazy'} decoding="async" />;
            return <li key={f.img} className="gog-icon" style={{ animationDelay: `${200 + i * 60}ms` }}>{f.href ? <a href={f.href}>{img}</a> : img}</li>;
          })}
        </ul>
      </div>
    </section>
  );
}

/** Station photo, else the game's cover, else the bundled game picture. */
function stationImage(s: Station, games: Game[]): string | null {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const key = themeKey(s.name);
  return s.images?.[0] ?? games.find((g) => same(g.title, s.name))?.coverImageUrl ?? (key ? themePosterUrl(key) : '/images/default-station.webp');
}

export function GogSetups({ stations, games }: { stations: Station[]; games: Game[] }) {
  const hour = useHourFrom();
  const half = useHalfFrom();
  if (!stations.length) return null;
  return (
    <section className="gog-section gog-wrap reveal" aria-labelledby="setups-title" id="setups">
      <GogTitle id="setups-title" sub="Premium console setups with ultimate comfort" action={<a href="/stations" className="gog-link">View all <IconArrow /></a>}>Our Gaming Setups</GogTitle>
      <ul className="gog-setups">
        {/* Home shows the first three setups; "View all" opens every station. */}
        {stations.slice(0, 3).map((s, i) => {
          const img = stationImage(s, games);
          return (
            <li key={s.id} className="gog-card gog-setup gog-reveal" style={{ animationDelay: `${Math.min(i, 6) * 70}ms` }}>
              <a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`} className="gog-setup-img" tabIndex={-1} aria-hidden>
                {img ? <Img src={img} alt="" sizes="(min-width:1024px) 25vw, (min-width:640px) 33vw, 50vw" className="h-full w-full object-cover" /> : <span className="gog-setup-ph"><IconGamepad /></span>}
              </a>
              <div className="gog-setup-body">
                <p className="gog-setup-no"><IconGamepad /> Setup {String(i + 1).padStart(2, '0')}</p>
                <h3 className="gog-setup-name"><a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`}>{s.name}</a></h3>
                <p className="gog-setup-meta">{consoleLabel(s.consoleType)} Gaming Station{s.maxPlayers > 1 ? ` · up to ${s.maxPlayers}` : ''}</p>
                <p className="gog-setup-slot">⏱ {setupSlotMinutes(s) === 30 ? '30 min slots' : '1 hour slots'}</p>
                <p className="gog-setup-price">{setupSlotMinutes(s) === 30 ? <><strong>{inr(half)}</strong> / 30 min</> : <><strong>{inr(hour)}</strong> / Hour</>}</p>
                <a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`} className="gog-btn gog-btn-gold gog-btn-sm">Book Now</a>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Pricing on the home page: the same per-console card + time-based rates block as the Pricing page (PricingNeon),
 * fed by the cafe's real pricing data.
 */
export function GogPricing({ list, cafeName }: { list?: PriceListContent; cafeName: string }) {
  return (
    <div className="gog-section gog-wrap reveal">
      <PriceList list={list} cafeName={cafeName} bare />
    </div>
  );
}

export function GogGames({ games, stations }: { games: Game[]; stations: Station[] }) {
  if (!games.length) return null;
  return (
    <section className="gog-section gog-wrap reveal gog-games-3d" aria-labelledby="games-title" id="games">
      <GogTitle id="games-title" sub="Play your favourite titles" action={<a href="/games" className="gog-link">View all <IconArrow /></a>}>Popular Games</GogTitle>
      <GamesCarousel3D games={games} stations={stations} />
    </section>
  );
}

/** Wide gold "Book Your Gaming Slot Now" button; sticks to the bottom of the screen on phones. */
export function GogBookBar() {
  return (
    <div className="gog-bookbar">
      <a href="/book" className="gog-btn gog-btn-gold gog-bookbar-btn"><IconGamepad className="gog-bookbar-ic" />Book Your Gaming Slot Now<IconArrow className="gog-btn-ic" /></a>
    </div>
  );
}

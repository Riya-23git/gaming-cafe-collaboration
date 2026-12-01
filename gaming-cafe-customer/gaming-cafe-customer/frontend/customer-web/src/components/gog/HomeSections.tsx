import type { CSSProperties, ReactNode } from 'react';
import { consoleLabel, inr } from '../../lib/format.js';
import { themeKey, themePosterUrl, themeVideoUrl } from '../../lib/theme-video.js';
import type { Game, HeroContent, PricingData, Station } from '../../lib/types.js';
import { Img } from '../Img.js';
import { PricingNeon } from '../PricingNeon.js';
import { InViewVideo } from './InViewVideo.js';
import {
  IconArrow, IconGamepad,
} from './icons.js';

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

/**
 * Facilities with a background that matches the name: a photo (public/images/…) where the cafe has one, otherwise a gold
 * pattern drawn in CSS (`gog-bg-<pattern>` in styles.css). Drop a photo in public/images/facilities/ and set `photo`.
 */
type Facility = { label: string; short: string; href?: string; photo?: string; pattern?: 'frost' | 'signal' };
const FACILITIES: Facility[] = [
  { label: 'Air Conditioned', short: 'AC Environment', photo: '/images/facilities/ac.jpg' },
  { label: 'Free Wi-Fi', short: 'Free Wi-Fi', photo: '/images/facilities/wifi.jpg' },
  { label: 'Snacks Available', short: 'Snacks Available', href: '/menu', photo: '/images/facilities/snacks.jpg' },
  { label: 'Premium Seating', short: 'Premium Seating', photo: '/images/facilities/seating.jpg' },
];
const SETUPS_PHOTO = '/images/facilities/setups.jpg';

/** Class + inline style that put a facility's photo (or pattern) behind a chip / card. */
const bgProps = (f: Pick<Facility, 'photo' | 'pattern'>) => ({
  className: f.photo ? 'gog-has-photo' : `gog-bg-${f.pattern ?? 'frost'}`,
  style: f.photo ? ({ ['--bg-img' as string]: `url("${f.photo}")` } as CSSProperties) : undefined,
});

export function GogHero({ hero, cafeName, setups }: { hero: HeroContent; cafeName: string; setups: number }) {
  const h = splitHeadline(hero.headline || 'Enter the game. Experience the legend.');
  const primary = hero.primaryCta ?? { label: 'Book Your Slot', href: '/book' };
  const secondary = hero.secondaryCta ?? { label: 'Explore Setups', href: '/stations' };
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
          <p className="gog-hero-sub">{hero.subheadline || `Premium gaming arena · ${cafeName}`}</p>
          <div className="gog-hero-cta">
            <a href={primary.href} className="gog-btn gog-btn-gold">{primary.label}<IconArrow className="gog-btn-ic" /></a>
            <a href={secondary.href} className="gog-btn gog-btn-ghost">{secondary.label}</a>
          </div>
        </div>
        <ul className="gog-chips" aria-label="Facilities">
          {(() => { const b = bgProps({ photo: SETUPS_PHOTO }); return <li className={`gog-chip gog-chip-setups ${b.className}`} style={b.style}><span>{setups} Premium<br />Gaming Setups</span></li>; })()}
          {FACILITIES.map((f) => {
            const b = bgProps(f);
            return <li key={f.short} className={`gog-chip ${b.className}`} style={b.style}><span>{f.short}</span></li>;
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
  return s.images?.[0] ?? games.find((g) => same(g.title, s.name))?.coverImageUrl ?? (key ? themePosterUrl(key) : null);
}

export function GogSetups({ stations, games }: { stations: Station[]; games: Game[] }) {
  if (!stations.length) return null;
  return (
    <section className="gog-section gog-wrap reveal" aria-labelledby="setups-title" id="setups">
      <GogTitle id="setups-title" sub="Premium console setups with ultimate comfort" action={<a href="/stations" className="gog-link">View all <IconArrow /></a>}>Our Gaming Setups</GogTitle>
      <ul className="gog-setups">
        {stations.map((s, i) => {
          const img = stationImage(s, games);
          return (
            <li key={s.id} className="gog-card gog-setup gog-reveal" style={{ animationDelay: `${Math.min(i, 6) * 70}ms` }}>
              <a href={`/stations/${s.id}`} className="gog-setup-img" tabIndex={-1} aria-hidden>
                {img ? <Img src={img} alt="" sizes="(min-width:1024px) 25vw, (min-width:640px) 33vw, 50vw" className="h-full w-full object-cover" /> : <span className="gog-setup-ph"><IconGamepad /></span>}
              </a>
              <div className="gog-setup-body">
                <p className="gog-setup-no"><IconGamepad /> Setup {String(i + 1).padStart(2, '0')}</p>
                <h3 className="gog-setup-name"><a href={`/stations/${s.id}`}>{s.name}</a></h3>
                <p className="gog-setup-meta">{consoleLabel(s.consoleType)} Gaming Station{s.maxPlayers > 1 ? ` · up to ${s.maxPlayers}` : ''}</p>
                <p className="gog-setup-price"><strong>{inr(s.basePricePerHour)}</strong> / Hour</p>
                <a href={`/book?game=${encodeURIComponent(s.name)}`} className="gog-btn gog-btn-gold gog-btn-sm">Book Now</a>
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
export function GogPricing({ data }: { data: PricingData }) {
  if (!data.consoles.length) return null;
  return (
    <section className="gog-section gog-wrap reveal" aria-labelledby="pricing-title" id="pricing">
      <GogTitle id="pricing-title" sub="Play more. Save more." action={<a href="/pricing" className="gog-link">Full pricing <IconArrow /></a>}>Pricing &amp; Packages</GogTitle>
      <PricingNeon data={data} />
    </section>
  );
}

export function GogFacilities() {
  return (
    <section className="gog-section gog-wrap reveal" aria-labelledby="facilities-title" id="facilities">
      <GogTitle id="facilities-title" sub="More than just gaming">Our Facilities</GogTitle>
      <ul className="gog-facilities">
        {FACILITIES.map((f, i) => {
          const b = bgProps(f);
          const inner = <><span aria-hidden className={`gog-facility-art ${b.className}`} style={b.style} /><span className="gog-facility-label">{f.label}</span></>;
          return (
            <li key={f.label} className="gog-card gog-facility gog-reveal" style={{ animationDelay: `${i * 80}ms` }}>
              {f.href ? <a href={f.href} className="gog-facility-in">{inner}</a> : <div className="gog-facility-in">{inner}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function GogGames({ games, stations }: { games: Game[]; stations: Station[] }) {
  if (!games.length) return null;
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return (
    <section className="gog-section gog-wrap reveal" aria-labelledby="games-title" id="games">
      <GogTitle id="games-title" sub="Play your favourite titles" action={<a href="/games" className="gog-link">View all <IconArrow /></a>}>Popular Games</GogTitle>
      <ul className="gog-games">
        {games.slice(0, 10).map((g, i) => {
          const key = themeKey(g.title);
          // Game clip (public/videos/live-<key>.mp4) when the game has one; otherwise the cover / station photo as before.
          const img = g.coverImageUrl ?? stations.find((s) => same(s.name, g.title))?.images?.[0] ?? (key ? themePosterUrl(key) : null);
          return (
            <li key={g.id} className="gog-game gog-reveal" style={{ animationDelay: `${Math.min(i, 8) * 50}ms` }}>
              <a href={`/book?game=${encodeURIComponent(g.title)}`} aria-label={`Book ${g.title}`}>
                {key ? (
                  <InViewVideo src={themeVideoUrl(key)} poster={themePosterUrl(key)} className="h-full w-full object-cover" />
                ) : img ? (
                  <Img src={img} alt="" sizes="(min-width:1024px) 18vw, 30vw" className="h-full w-full object-cover" />
                ) : (
                  <span className="gog-game-ph"><IconGamepad /></span>
                )}
                <span className="gog-game-name">{g.title}</span>
              </a>
            </li>
          );
        })}
      </ul>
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

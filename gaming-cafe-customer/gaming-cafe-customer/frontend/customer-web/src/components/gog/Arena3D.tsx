import { useEffect, useRef, type CSSProperties } from 'react';
import { InViewVideo } from './InViewVideo.js';

/**
 * "Step into the arena": a 3D room. The visitor stands inside a curved wall of looping game clips and cafe footage
 * (two rows on a cylinder). The section scrolls normally; the wall slowly swings left and right and the captions in
 * the centre take turns. With "reduce motion" the wall stays still.
 */
type Tile = { video: string; poster: string };
const TILES: Tile[] = [
  { video: '/videos/intro-gaming-tv.mp4', poster: '/videos/intro-gaming-tv-poster.jpg' },
  { video: '/videos/live-gow.mp4', poster: '/videos/live-gow.jpg' },
  { video: '/videos/hero-gamers-v2.mp4', poster: '/videos/hero-gamers-poster.jpg' },
  { video: '/videos/live-gta.mp4', poster: '/videos/live-gta.jpg' },
  { video: '/videos/live-spidey.mp4', poster: '/videos/live-spidey.jpg' },
  { video: '/videos/intro-cyberpunk-room.mp4', poster: '/videos/intro-cyberpunk-room-poster.jpg' },
  { video: '/videos/live-fc.mp4', poster: '/videos/live-fc.jpg' },
  { video: '/videos/hero-purple-pad-v10.mp4', poster: '/videos/hero-purple-pad-v10-poster.jpg' },
  { video: '/videos/live-wwe.mp4', poster: '/videos/live-wwe.jpg' },
];

export function Arena3D({ captions }: { captions: Array<{ kicker: string; title: string }> }) {
  const sec = useRef<HTMLElement>(null);

  // Normal scrolling (no pinned scroll). The wall swings left and right on its own (CSS); the captions take turns.
  useEffect(() => {
    const el = sec.current;
    if (!el || captions.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let idx = 0;
    const id = window.setInterval(() => {
      idx = (idx + 1) % captions.length;
      el.querySelectorAll('.ar3-cap').forEach((c, i) => c.classList.toggle('is-on', i === idx));
    }, 3500);
    return () => window.clearInterval(id);
  }, [captions.length]);

  const per = TILES.length;
  return (
    <section ref={sec} className="ar3" aria-labelledby="arena-title">
      <div className="ar3-sticky">
        <div className="ar3-room" aria-hidden>
          <div className="ar3-wall">
            {[0, 1].map((row) =>
              TILES.map((t, i) => (
                <figure
                  key={`${row}-${i}`}
                  className="ar3-tile"
                  style={{ ['--a' as string]: `${(i + row * 0.5) * (360 / per)}deg`, ['--row' as string]: row } as CSSProperties}
                >
                  <InViewVideo src={row === 0 ? t.video : TILES[(i + 4) % per]!.video} poster={row === 0 ? t.poster : TILES[(i + 4) % per]!.poster} className="ar3-media" />
                </figure>
              )),
            )}
          </div>
          <div className="ar3-ring ar3-ring-a" />
          <div className="ar3-ring ar3-ring-b" />
        </div>
        <div className="ar3-copy">
          <h2 id="arena-title" className="ar3-title">
            <span>Step into</span>
            <span className="ar3-gold">the arena</span>
          </h2>
          <div className="ar3-caps">
            {captions.map((c, i) => (
              <p key={c.title} className={`ar3-cap${i === 0 ? ' is-on' : ''}`}>
                <span className="ar3-kicker">{c.kicker}</span>
                <span className="ar3-capt">{c.title}</span>
              </p>
            ))}
          </div>
          <a href="/book" className="gog-btn gog-btn-gold ar3-cta">Book your slot</a>
        </div>
      </div>
    </section>
  );
}

/** Two crossing 3D marquee ribbons (gold and black) that run in opposite directions. */
export function Ribbons3D({ words }: { words: string[] }) {
  if (!words.length) return null;
  const run = (k: string) => (
    <span className="rb3-run">
      {[...words, ...words].map((w, i) => (
        <span key={`${k}${i}`} className="rb3-item">{w}<i className="rb3-dot" /></span>
      ))}
    </span>
  );
  return (
    <div className="rb3" aria-hidden="true">
      <div className="rb3-band rb3-gold"><div className="rb3-track">{run('a')}{run('b')}</div></div>
      <div className="rb3-band rb3-dark" aria-hidden><div className="rb3-track rb3-rev">{run('c')}{run('d')}</div></div>
    </div>
  );
}

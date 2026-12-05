import { useEffect, useRef, type CSSProperties } from 'react';
import { InViewVideo } from './InViewVideo.js';

/**
 * "Step into the arena": a scroll-pinned 3D room. The visitor stands inside a curved wall of looping game clips and
 * cafe footage (two rows on a cylinder); scrolling turns the wall around them and pushes the camera forward, while
 * three captions swap in the centre. Pure CSS 3D driven by one --p (0..1) scroll variable.
 * With "reduce motion" the section is a short, still panorama (no pinning).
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

  useEffect(() => {
    const el = sec.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.classList.add('is-live');
    let frame = 0;
    const update = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      const p = span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0;
      el.style.setProperty('--p', p.toFixed(4));
      const idx = Math.min(captions.length - 1, Math.floor(p * captions.length * 0.999));
      el.querySelectorAll('.ar3-cap').forEach((c, i) => c.classList.toggle('is-on', i === idx));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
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
        <div className="ar3-progress" aria-hidden><span /></div>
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

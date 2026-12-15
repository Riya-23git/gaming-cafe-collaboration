import { useEffect, useRef } from 'react';
import { themeKey, themePosterUrl, themeVideoUrl } from '../lib/theme-video.js';
import type { Game } from '../lib/types.js';

/**
 * Games section: every game as a tall card in one row that slides left on its own, endlessly (marquee), with the game's clip
 * playing (uploaded clip, else the bundled theme clip). Video only; one common Book now button sits under the row.
 * The row is the games repeated (at least 8 cards), then that whole run again, so sliding it by half loops without a jump; the
 * repeats are hidden from screen readers. Hover or keyboard focus pauses it. Reduced motion: no sliding, scroll by hand.
 * Clips play only while on screen, and never for people who ask for reduced motion.
 */
export function GameClips({ games }: { games: Game[] }) {
  const list = games;
  const wrap = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const root = wrap.current;
    if (!root) return;
    const videos = [...root.querySelectorAll('video')];
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      videos.forEach((v) => v.pause());
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const v = e.target as HTMLVideoElement;
        if (e.isIntersecting) void v.play().catch(() => undefined);
        else v.pause();
      }
    }, { threshold: 0.25 });
    videos.forEach((v) => io.observe(v));
    return () => io.disconnect();
  }, [list.length]);

  if (!list.length) return null;
  const run: Game[] = [];
  while (run.length < Math.max(8, list.length)) run.push(...list);
  const cards = [...run, ...run];
  return (
    <>
    <div className="gmq">
    <ul ref={wrap} className="gmq-track" aria-label="Games you can play" style={{ ['--gm-dur' as string]: `${run.length * 5}s` }}>
      {cards.map((g, i) => {
        const copy = i >= list.length;
        const key = themeKey(g.title);
        const clip = g.videoUrl || (key ? themeVideoUrl(key) : null);
        const poster = g.coverImageUrl || (key ? themePosterUrl(key) : undefined);
        return (
          <li key={i} id={copy ? undefined : `gc-${g.id}`} className="gmq-item" aria-hidden={copy || undefined}>
            <div className="gclip">
              {clip ? (
                <video className="gclip-media" src={clip} poster={poster} muted loop playsInline preload="metadata" aria-hidden="true" />
              ) : poster ? (
                <img className="gclip-media" src={poster} alt="" loading="lazy" />
              ) : (
                <span className="gclip-media gclip-fallback" aria-hidden />
              )}
            </div>
          </li>
        );
      })}
    </ul>
    </div>
    <a href="/book" className="gclip-book gmq-book">
      Book now <span aria-hidden>→</span>
    </a>
    </>
  );
}

import { useEffect, useRef } from 'react';
import { consoleLabel } from '../lib/format.js';
import { themeKey, themePosterUrl, themeVideoUrl } from '../lib/theme-video.js';
import type { Game } from '../lib/types.js';

/**
 * Games section, under the bento: up to five games as tall cards with the game's clip playing behind
 * (uploaded clip, else the bundled theme clip), the game name, its consoles and Book now.
 * Clips play only while on screen, and never for people who ask for reduced motion.
 */
export function GameClips({ games }: { games: Game[] }) {
  const list = games.slice(0, 5);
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
  return (
    <ul ref={wrap} className="gclips" aria-label="Games you can play">
      {list.map((g) => {
        const key = themeKey(g.title);
        const clip = g.videoUrl || (key ? themeVideoUrl(key) : null);
        const poster = g.coverImageUrl || (key ? themePosterUrl(key) : undefined);
        const consoles = [...new Set(g.supportedConsoles.map(consoleLabel))];
        return (
          <li key={g.id} id={`gc-${g.id}`} className="gclip">
            {clip ? (
              <video className="gclip-media" src={clip} poster={poster} muted loop playsInline preload="metadata" aria-hidden="true" />
            ) : poster ? (
              <img className="gclip-media" src={poster} alt="" loading="lazy" />
            ) : (
              <span className="gclip-media gclip-fallback" aria-hidden />
            )}
            <div className="gclip-body">
              <h3 className="gclip-title">{g.title}</h3>
              <p className="gclip-consoles">
                {consoles.map((c) => <span key={c}>🎮 {c}</span>)}
              </p>
              <a href={`/book?game=${encodeURIComponent(g.title)}`} className="gclip-book">
                Book now <span aria-hidden>→</span>
              </a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

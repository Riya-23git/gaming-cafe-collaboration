import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { themeKey, themePosterUrl, themeVideoUrl } from '../lib/theme-video.js';
import type { Game } from '../lib/types.js';

/** How long each game stays in the middle before the row moves on by itself */
const AUTO_MS = 4500;

/**
 * Games section (the /games page): a centred "cover-flow". One game sits large in the middle with two smaller ones on
 * each side, and every visible card plays its clip (muted, looping). The row moves on by itself every few seconds
 * (auto scroll) and can be moved by hand: drag with the mouse, swipe on touch, scroll sideways on a trackpad /
 * Shift + mouse wheel, ← / → keys, the arrow buttons, or click a side card to bring it to the middle. Auto scroll waits
 * while the pointer is over the row or it is being dragged; clicking the middle card pauses / resumes everything.
 * Arriving from the home carousel (/games?game=<id>) opens with that game in the middle. No full-screen view anywhere.
 * Responsive: on phones the side cards peek in from the edges.
 */
export function GameClips({ games }: { games: Game[] }) {
  const list = games;
  const n = list.length;
  const stage = useRef<HTMLDivElement>(null);
  const [center, setCenter] = useState(0);
  const [paused, setPaused] = useState(false);   // middle card clicked: videos + auto scroll stopped
  const [hold, setHold] = useState(false);       // pointer over the row / dragging: auto scroll waits
  const centerRef = useRef(0);
  centerRef.current = center;
  const dragged = useRef(false);

  // Arriving from the home page carousel: /games?game=<id> → that game in the middle
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('game');
    const i = id ? list.findIndex((g) => g.id === id) : -1;
    if (i >= 0) setCenter(i);
  }, [list]);

  /** Move the middle to game i. `user` = a visitor action, which also records the game in the address bar. */
  const go = useCallback((i: number, user = true) => {
    if (!n) return;
    const idx = ((i % n) + n) % n;
    setCenter(idx);
    if (user) {
      setPaused(false);
      const url = new URL(window.location.href);
      url.searchParams.set('game', list[idx]!.id);
      window.history.replaceState(window.history.state, '', url);
    }
  }, [n, list]);

  // Auto scroll
  useEffect(() => {
    if (n < 2 || paused || hold) return;
    const t = window.setTimeout(() => {
      if (document.visibilityState === 'visible') go(centerRef.current + 1, false);
    }, AUTO_MS);
    return () => window.clearTimeout(t);
  }, [n, paused, hold, center, go]);

  // Every visible card (middle + 2 each side) plays its clip; cards out of view are paused.
  useEffect(() => {
    const root = stage.current;
    if (!root) return;
    root.querySelectorAll<HTMLVideoElement>('video').forEach((v) => {
      let d = Math.abs(Number(v.dataset.idx) - center);
      d = Math.min(d, n - d);
      if (d <= 2 && !paused) {
        v.muted = true; // browsers only autoplay muted video
        void v.play().catch(() => undefined);
      } else {
        v.pause();
      }
    });
  }, [center, paused, n]);

  // Manual scroll: mouse drag / touch swipe (one card per ~quarter card width dragged) and sideways wheel / trackpad.
  useEffect(() => {
    const st = stage.current;
    if (!st || n < 2) return;
    let startX: number | null = null;
    const stepPx = () => Math.max(60, (st.querySelector<HTMLElement>('.gcf-card.is-mid')?.offsetWidth ?? 240) * 0.35);
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      startX = e.clientX;
      dragged.current = false;
      setHold(true);
    };
    const move = (e: PointerEvent) => {
      if (startX === null) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 6) {
        dragged.current = true;
        st.classList.add('is-dragging');
      }
      if (Math.abs(dx) >= stepPx()) {
        go(centerRef.current + (dx < 0 ? 1 : -1));
        startX = e.clientX; // keep dragging to move further
      }
    };
    const up = (e: PointerEvent) => {
      if (startX === null) return;
      startX = null;
      st.classList.remove('is-dragging');
      if (e.pointerType !== 'mouse' || !st.matches(':hover')) setHold(false);
      // a drag must not also count as a click on the card under the pointer
      if (dragged.current) window.setTimeout(() => (dragged.current = false), 0);
    };
    let acc = 0;
    let lock = 0;
    const wheel = (e: WheelEvent) => {
      const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
      if (!dx) return; // plain vertical wheel keeps scrolling the page
      e.preventDefault();
      acc += dx;
      const now = performance.now();
      if (Math.abs(acc) > 40 && now > lock) {
        go(centerRef.current + (acc > 0 ? 1 : -1));
        acc = 0;
        lock = now + 320;
      }
    };
    st.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    st.addEventListener('wheel', wheel, { passive: false });
    return () => {
      st.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      st.removeEventListener('wheel', wheel);
    };
  }, [n, go]);

  if (!n) return null;
  // Signed distance of card i from the middle, wrapped so the ring has no ends (-2..2 visible).
  const dist = (i: number) => {
    let d = i - center;
    if (d > n / 2) d -= n;
    if (d < -n / 2) d += n;
    return d;
  };
  const sel = list[center]!;

  return (
    <>
      <div
        ref={stage}
        className="gcf"
        role="region"
        aria-roledescription="carousel"
        aria-label="Games you can play"
        tabIndex={0}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHold(true); }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse' && !e.buttons) setHold(false); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); go(center + 1); }
          if (e.key === 'ArrowLeft') { e.preventDefault(); go(center - 1); }
        }}
      >
        {list.map((g, i) => {
          const d = dist(i);
          const ad = Math.abs(d);
          const key = themeKey(g.title);
          const clip = g.videoUrl || (key ? themeVideoUrl(key) : null);
          const poster = g.coverImageUrl || (key ? themePosterUrl(key) : undefined);
          const mid = d === 0;
          return (
            <button
              key={g.id}
              type="button"
              className={`gcf-card${mid ? ' is-mid' : ''}`}
              style={{
                ['--s' as string]: Math.sign(d),
                ['--k' as string]: ad === 0 ? '0' : ad === 1 ? 'var(--o1)' : ad === 2 ? 'var(--o2)' : 'var(--o3)',
                ['--ad' as string]: Math.min(ad, 3),
                zIndex: 10 - Math.min(ad, 3),
              } as CSSProperties}
              aria-hidden={ad > 2 || undefined}
              tabIndex={ad > 2 ? -1 : undefined}
              aria-label={mid ? `${paused ? 'Play' : 'Pause'} ${g.title} video` : `Show ${g.title}`}
              onClick={() => {
                if (dragged.current) return;
                if (mid) setPaused((p) => !p);
                else go(i);
              }}
            >
              {clip ? (
                // poster only covers the moment before the clip's first frame arrives
                <video className="gcf-media" src={clip} poster={poster} muted loop playsInline preload={ad <= 2 ? 'auto' : 'metadata'} aria-hidden="true" data-idx={i} />
              ) : poster ? (
                <img className="gcf-media" src={poster} alt="" loading="lazy" draggable={false} />
              ) : (
                <span className="gcf-media gclip-fallback" aria-hidden />
              )}
              {mid && clip && paused && (
                <span className="gcf-play" aria-hidden>
                  <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                </span>
              )}
              {mid && <span className="gcf-name">{g.title}</span>}
            </button>
          );
        })}
      </div>

      {n > 1 && (
        <div className="gcf-nav">
          <button type="button" className="gc3-btn" aria-label="Previous game" onClick={() => go(center - 1)}>
            <svg viewBox="0 0 24 24" aria-hidden className="gcf-ic"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <span className="gcf-count" aria-live={paused || hold ? 'polite' : 'off'}>{center + 1} / {n}</span>
          <button type="button" className="gc3-btn" aria-label="Next game" onClick={() => go(center + 1)}>
            <svg viewBox="0 0 24 24" aria-hidden className="gcf-ic"><path d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>
      )}

      <a href={`/book?game=${encodeURIComponent(sel.title)}`} className="gclip-book gmq-book">
        Book {sel.title} <span aria-hidden>→</span>
      </a>
    </>
  );
}

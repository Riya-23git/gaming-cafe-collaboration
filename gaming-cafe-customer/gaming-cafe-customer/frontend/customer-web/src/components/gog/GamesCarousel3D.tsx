import { useEffect, useRef, type CSSProperties } from 'react';
import { themeKey, themePosterUrl, themeVideoUrl } from '../../lib/theme-video.js';
import type { Game, Station } from '../../lib/types.js';
import { Img } from '../Img.js';
import { IconArrow, IconGamepad } from './icons.js';

/**
 * Popular games as a real 3D carousel: the game cards (still poster images – no video plays here on scroll, hover or
 * click) stand on a ring that turns
 * slowly by itself; drag / swipe to spin it, or use the arrow buttons. Cards facing away dim, the front card glows and
 * lifts. A reflective gold floor sits under the ring. Every card is still a normal link (keyboard: Tab focuses a card
 * and the ring turns it to the front). "Reduce motion" stops the auto-spin.
 * Clicking a card opens the Games page with that game selected (/games?game=<id>), where only that clip grows and plays.
 */
export function GamesCarousel3D({ games, stations }: { games: Game[]; stations: Station[] }) {
  const items = games.slice(0, 10);
  const ring = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const api = useRef<{ go: (dir: number) => void; focus: (i: number) => void } | null>(null);
  const n = Math.max(items.length, 1);
  const step = 360 / n;

  useEffect(() => {
    const r = ring.current;
    const st = stage.current;
    if (!r || !st) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cards = Array.from(r.querySelectorAll<HTMLElement>('.gc3-card'));
    let angle = 0;
    let vel = 0;
    let target: number | null = null;
    let hover = false;
    let drag: { x: number; a: number; moved: number; t: number } | null = null;
    let last = performance.now();
    let frame = 0;
    let visible = true;

    const paint = () => {
      r.style.setProperty('--spin', `${angle.toFixed(2)}deg`);
      let best = 0;
      let bestCos = -2;
      cards.forEach((c, i) => {
        const rel = ((i * step + angle) * Math.PI) / 180;
        const f = Math.cos(rel);
        c.style.setProperty('--f', f.toFixed(3));
        if (f > bestCos) {
          bestCos = f;
          best = i;
        }
      });
      cards.forEach((c, i) => c.classList.toggle('is-front', i === best));
    };
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      // inside the 3D game world: only spin while the camera is at this panel
      const panel = st.closest('.gw-panel');
      if (panel && !panel.classList.contains('is-active')) {
        frame = visible ? requestAnimationFrame(loop) : 0;
        return;
      }
      if (!drag) {
        if (target !== null) {
          angle += (target - angle) * Math.min(1, dt * 7);
          if (Math.abs(target - angle) < 0.05) {
            angle = target;
            target = null;
          }
        } else if (Math.abs(vel) > 0.5) {
          angle += vel * dt;
          vel *= Math.pow(0.08, dt);
        } else if (!hover && !reduced) {
          angle -= 9 * dt; // auto-spin
        }
      }
      paint();
      frame = visible ? requestAnimationFrame(loop) : 0;
    };
    const snap = (a: number) => Math.round(a / step) * step;
    api.current = {
      go: (dir) => {
        vel = 0;
        target = snap((target ?? angle) - dir * step);
      },
      focus: (i) => {
        // shortest turn that brings card i to the front (angle = -i*step mod 360)
        const want = -i * step;
        const k = Math.round((angle - want) / 360);
        vel = 0;
        target = want + k * 360;
      },
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, a: angle, moved: 0, t: performance.now() };
      target = null;
      vel = 0;
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      drag.moved = Math.max(drag.moved, Math.abs(dx));
      if (drag.moved > 6) st.classList.add('is-dragging');
      const prev = angle;
      angle = drag.a + dx * (360 / Math.max(600, st.clientWidth * 1.6));
      const now = performance.now();
      vel = ((angle - prev) / Math.max(1, now - drag.t)) * 1000;
      drag.t = now;
    };
    const up = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (Math.abs(vel) < 25) target = snap(angle);
      // let the click through only when it was a tap, not a drag
      setTimeout(() => st.classList.remove('is-dragging'), 0);
      if (moved > 6) st.dataset.justDragged = '1';
      setTimeout(() => delete st.dataset.justDragged, 50);
    };
    const click = (e: MouseEvent) => {
      if (st.dataset.justDragged) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const enter = () => (hover = true);
    const leave = () => (hover = false);
    st.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    st.addEventListener('click', click, true);
    st.addEventListener('pointerenter', enter);
    st.addEventListener('pointerleave', leave);
    const io = new IntersectionObserver(([en]) => {
      visible = !!en?.isIntersecting;
      if (visible && !frame) {
        last = performance.now();
        frame = requestAnimationFrame(loop);
      }
    });
    io.observe(st);
    paint();
    return () => {
      io.disconnect();
      if (frame) cancelAnimationFrame(frame);
      st.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      st.removeEventListener('click', click, true);
      st.removeEventListener('pointerenter', enter);
      st.removeEventListener('pointerleave', leave);
    };
  }, [n, step]);

  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return (
    <div className="gc3" style={{ ['--n' as string]: n } as CSSProperties}>
      <div ref={stage} className="gc3-stage">
        <div className="gc3-floor" aria-hidden />
        <div ref={ring} className="gc3-ring">
          {items.map((g, i) => {
            const key = themeKey(g.title);
            const station = stations.find((s) => same(s.name, g.title));
            const img = g.coverImageUrl ?? station?.images?.[0] ?? (key ? themePosterUrl(key) : '/images/default-station.webp');
            // Clip uploaded in the admin (game, else its station), else the bundled clip for well-known titles.
            const clip = g.videoUrl ?? station?.videoUrl ?? (key ? themeVideoUrl(key) : null);
            // Still image only: the clip's poster when the game has a clip, else its cover / station photo.
            const still = clip ? ((key ? themePosterUrl(key) : null) ?? img) : img;
            const href = `/games?game=${encodeURIComponent(g.id)}`;
            return (
              <div key={g.id} className="gc3-card" style={{ ['--i' as string]: i } as CSSProperties}>
                <a
                  href={href}
                  aria-label={`${g.title}: watch on the Games page`}
                  onFocus={() => api.current?.focus(i)}
                  draggable={false}
                >
                  {still ? (
                    <Img src={still} alt="" sizes="16rem" className="gc3-media" draggable={false} />
                  ) : (
                    <span className="gc3-ph"><IconGamepad /></span>
                  )}
                  <span className="gc3-shine" aria-hidden />
                  <span className="gc3-name" aria-hidden>{g.title}</span>
                </a>
              </div>
            );
          })}
        </div>
      </div>
      <div className="gc3-nav">
        <button type="button" className="gc3-btn" aria-label="Previous game" onClick={() => api.current?.go(-1)}><IconArrow className="gc3-flip" /></button>
        <span className="gc3-hint" aria-hidden>Drag to spin</span>
        <button type="button" className="gc3-btn" aria-label="Next game" onClick={() => api.current?.go(1)}><IconArrow /></button>
      </div>
    </div>
  );
}

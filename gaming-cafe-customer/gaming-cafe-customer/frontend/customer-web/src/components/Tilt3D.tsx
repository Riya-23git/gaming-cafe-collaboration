import { useEffect } from 'react';

/**
 * 3D hover for cards, game tiles and facility chips (any element matching TILT_SELECTOR, on every page):
 * the card tilts towards the pointer in perspective, lifts towards the viewer, and a light glare follows the pointer
 * over a gold gradient edge. One delegated listener, rAF-throttled, pure CSS transforms (GPU friendly).
 * The glare layer (<span class="t3d-fx">) is added on first hover, so server HTML and hydration are untouched.
 * Also sets --scroll (0..1) on <html> for the gold scroll-progress bar.
 * Touch screens get no tilt (no hover); "reduce motion" turns everything off.
 */
export const TILT_SELECTOR = '.gog-card, .gog-game > a, .gog-chip, .pr-console, .t3d, .cm-card, .games-bento-tile, .holo.group, .holo.rounded-card';
const MAX = 11; // degrees

export function Tilt3D() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const root = document.documentElement;
    root.classList.add('t3d-ready');

    let scrollFrame = 0;
    const onScroll = () => {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        const max = root.scrollHeight - window.innerHeight;
        root.style.setProperty('--scroll', max > 0 ? (window.scrollY / max).toFixed(4) : '0');
      });
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    let active: HTMLElement | null = null;
    let frame = 0;
    let last: PointerEvent | null = null;

    const release = (el: HTMLElement) => {
      el.classList.remove('is-tilting');
      el.style.removeProperty('--rot');
    };
    const apply = () => {
      frame = 0;
      if (!active || !last) return;
      const r = active.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (last.clientX - r.left) / r.width));
      const y = Math.min(1, Math.max(0, (last.clientY - r.top) / r.height));
      // One rotation about the (rx, ry, 0) axis = the CSS `rotate` property, which composes with any running
      // transform animation (the reveal keyframes hold `transform`, so a plain transform tilt would be overridden).
      const rx = (0.5 - y) * MAX;
      const ry = (x - 0.5) * MAX;
      const ang = Math.hypot(rx, ry);
      active.style.setProperty('--rot', ang < 0.05 ? '0 0 1 0deg' : `${(rx / ang).toFixed(3)} ${(ry / ang).toFixed(3)} 0 ${ang.toFixed(2)}deg`);
      active.style.setProperty('--gx', `${(x * 100).toFixed(1)}%`);
      active.style.setProperty('--gy', `${(y * 100).toFixed(1)}%`);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const target = (e.target as Element | null)?.closest<HTMLElement>(TILT_SELECTOR) ?? null;
      if (target !== active) {
        if (active) release(active);
        active = target;
        if (active) {
          if (!active.querySelector(':scope > .t3d-fx')) {
            const fx = document.createElement('span');
            fx.className = 't3d-fx';
            fx.setAttribute('aria-hidden', 'true');
            active.appendChild(fx);
          }
          active.classList.add('is-tilting');
        }
      }
      last = e;
      if (active && !frame) frame = requestAnimationFrame(apply);
    };
    const onLeave = () => {
      if (active) release(active);
      active = null;
    };
    if (fine) {
      document.addEventListener('pointermove', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }
    return () => {
      root.classList.remove('t3d-ready');
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      if (frame) cancelAnimationFrame(frame);
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
    };
  }, []);

  return <div className="scroll-progress" aria-hidden="true" />;
}

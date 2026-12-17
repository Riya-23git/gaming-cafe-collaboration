import { useEffect } from 'react';
import { usePageContext } from 'vike-react/usePageContext';

/**
 * Turns the content blocks of every inner page into 3D holo-panels:
 *  - adds the `holo` class and a decoration layer (gold corner brackets, HUD scanline) to cards and panels;
 *  - flies each one in from depth the first time it scrolls into view (`holo-in`).
 * Runs after each page change; also watches for blocks that appear later (lists that load in the browser).
 * Pure decoration: nothing changes for screen readers; with "reduce motion" panels just appear.
 */
export const HOLO_SELECTOR = [
  '.bk-panel', '.fl-card', '.login-shell', '.board', '.pr-console', '.pr-rule', '.cm-card', '.games-bento-tile',
  'main:not(.gog) ul > li > a.group.relative.flex', 'main .rounded-card', 'main .rounded-2xl.border', 'main .border.border-line.rounded-xl',
  '.co-card', '.co-summary', '.ad-card', '.acct-card',
].join(', ');

export function HoloFX() {
  const { urlPathname } = usePageContext();

  useEffect(() => {
    if (urlPathname === '/') return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const io = reduced
      ? null
      : new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              if (!e.isIntersecting) continue;
              const el = e.target as HTMLElement;
              el.classList.add('holo-in');
              io?.unobserve(el);
            }
          },
          { rootMargin: '0px 0px -6% 0px', threshold: 0.06 },
        );
    let n = 0;
    const scan = () => {
      document.querySelectorAll<HTMLElement>(HOLO_SELECTOR).forEach((el) => {
        if (el.classList.contains('holo')) {
          if (!el.classList.contains('holo-in')) { if (io) io.observe(el); else el.classList.add('holo-in'); }
          return;
        }
        if (el.matches('input, select, textarea, button, img, video, iframe, label, span, p')) return; // controls and text, not panels
        if (el.getBoundingClientRect().width < 120) return;
        if (el.closest('.holo') && el.closest('.holo') !== el) return; // no panels inside panels
        el.classList.add('holo');
        el.style.setProperty('--holo-i', String(n++ % 6));
        const fx = document.createElement('span');
        fx.className = 'holo-fx';
        fx.setAttribute('aria-hidden', 'true');
        el.appendChild(fx);
        if (io) io.observe(el);
        else el.classList.add('holo-in');
      });
    };
    // HUD label above the page title: "// SECTOR 02 · STATIONS"
    const SECTORS = ['/stations', '/games', '/pricing', '/menu', '/tournaments', '/events', '/offers', '/gallery', '/blog', '/contact', '/book', '/checkout', '/login', '/account'];
    const seg = urlPathname.split('/')[1] ?? '';
    // /new-offer is shown as "Offers" in the navbar, so it shares the Offers sector and label.
    const top = seg === 'new-offer' ? '/offers' : `/${seg}`;
    const no = String(Math.max(0, SECTORS.indexOf(top)) + 2).padStart(2, '0');
    const label = (top.slice(1) || 'home').replace(/-/g, ' ').toUpperCase();
    document.querySelectorAll<HTMLElement>('#main h1').forEach((h) => (h.dataset.hud = `SECTOR ${no} · ${label}`));
    scan();
    const mo = new MutationObserver(() => scan());
    const main = document.getElementById('main');
    if (main) mo.observe(main, { childList: true, subtree: true });
    return () => {
      io?.disconnect();
      mo.disconnect();
    };
  }, [urlPathname]);

  return null;
}

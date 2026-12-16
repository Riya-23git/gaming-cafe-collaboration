import { useEffect, useState } from 'react';

/**
 * Opening loading screen (decorative, hidden from assistive technology): the cafe logo is revealed from left to right
 * behind a light line, a red progress bar fills, then the screen fades away and the hero animates in.
 *  - Shown on every full page load (opening the site, refresh, typing a URL). Moving between pages inside the site
 *    does not show it again (the layout stays mounted), so browsing stays instant.
 *  - Never holds a visitor longer than MAX_MS. CSS hides it at that time on its own (styles.css .preloader), so it can
 *    never block the page even if JavaScript fails. The site's CSP allows no inline scripts, so none are used.
 *  - With "reduce motion" switched on, the pieces do not fly in and the screen leaves as soon as the page has loaded.
 */

/** Let the logo finish assembling before leaving (ms since navigation start). */
const MIN_MS = 4500; // the full logo animation plays on every load and refresh (4.5 s)
/** Upper limit; keep in step with the 5.2s delay of .preloader in styles.css. */
const MAX_MS = 5200;
/** Length of the fade-out (.preloader.is-done) before the element is removed. */
const FADE_MS = 700;

/** Fired on window when the loading screen starts fading out; window.__gcsPreloaderDone is set at the same time. */
export const PRELOADER_DONE = 'gcs:preloader-done';

export function Preloader({ logo, name }: { logo?: string | null; name: string }) {
  const [phase, setPhase] = useState<'run' | 'done' | 'gone'>('run');
  const [js, setJs] = useState(false);

  useEffect(() => {
    setJs(true);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Only ever move forward: the page-load timer and the MAX_MS cap both end the run, whichever comes first.
    const done = () => setPhase((p) => (p === 'run' ? 'done' : p));
    let wait = 0;
    const finish = () => {
      wait = window.setTimeout(done, Math.max(0, (reduced ? 0 : MIN_MS) - performance.now()));
    };
    if (document.readyState === 'complete') finish();
    else window.addEventListener('load', finish, { once: true });
    const cap = window.setTimeout(done, Math.max(0, MAX_MS - performance.now()));
    return () => {
      window.removeEventListener('load', finish);
      window.clearTimeout(wait);
      window.clearTimeout(cap);
    };
  }, []);

  useEffect(() => {
    if (phase !== 'done') return;
    // Tell the page the loading screen is leaving (the home page opens its Game pass offer then).
    (window as { __gcsPreloaderDone?: boolean }).__gcsPreloaderDone = true;
    window.dispatchEvent(new Event(PRELOADER_DONE));
    const t = window.setTimeout(() => setPhase('gone'), FADE_MS);
    return () => window.clearTimeout(t);
  }, [phase]);

  if (phase === 'gone') return null;
  return (
    <div aria-hidden="true" className={`preloader${js ? ' is-js' : ''}${phase === 'done' ? ' is-done' : ''}`}>
      <div className="pl-inner">
        {logo ? (
          <div className="pl-logo">
            <img className="pl-base" src={logo} alt="" decoding="async" />
            <img className="pl-part pl-reveal" src={logo} alt="" decoding="async" />
            <span className="pl-shine" />
          </div>
        ) : (
          <p className="pl-name font-heading">{name}</p>
        )}
        <div className="pl-bar"><div className="pl-fill" /></div>
        <p className="pl-label">Loading experience</p>
      </div>
    </div>
  );
}

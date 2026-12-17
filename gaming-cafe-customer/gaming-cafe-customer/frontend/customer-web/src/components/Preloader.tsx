import { useEffect, useState } from 'react';

/**
 * Opening loading screen (decorative, hidden from assistive technology): the cafe logo is revealed from left to right
 * behind a light line, a red progress bar fills, then the screen fades away and the hero animates in.
 *  - Shown when the website is opened in a new tab or window. When it finishes it marks the tab (sessionStorage
 *    INTRO_KEY); /intro.js (loaded in <head>) then hides it before the first paint on refreshes and typed URLs in
 *    that tab, and this component skips straight to the end. Moving between pages inside the site never shows it.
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

/** sessionStorage key (one per tab) set once the loading screen has played; keep in step with public/intro.js. */
const INTRO_KEY = 'gcs_intro';

/** Fired on window when the loading screen starts fading out; window.__gcsPreloaderDone is set at the same time. */
export const PRELOADER_DONE = 'gcs:preloader-done';

export function Preloader({ logo, name }: { logo?: string | null; name: string }) {
  const [phase, setPhase] = useState<'run' | 'done' | 'gone'>('run');
  const [js, setJs] = useState(false);

  useEffect(() => {
    setJs(true);
    // Already played in this tab (public/intro.js has hidden it): finish at once so the page and its pop-up go ahead.
    if (document.documentElement.classList.contains('intro-seen')) {
      setPhase('done');
      return;
    }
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
    try {
      sessionStorage.setItem(INTRO_KEY, '1');
    } catch {
      // storage blocked: the loading screen simply plays again next time
    }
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

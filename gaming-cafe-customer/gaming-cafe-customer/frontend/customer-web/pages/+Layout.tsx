import { useEffect, useState, type ReactNode } from 'react';
import { navigate } from 'vike/client/router';
import { usePageContext } from 'vike-react/usePageContext';
import { brandStyle } from '@gcs/ui';
import type { PublicSiteBootstrap } from '@gcs/types';
import '../src/fonts.css';
import '../src/styles.css';
import { CursorFx } from '../src/components/CursorFx.js';
import { Footer } from '../src/components/Footer.js';
import { Header } from '../src/components/Header.js';
import { LiveSession } from '../src/components/LiveSession.js';
import { InnerWorld3D } from '../src/components/gog/InnerWorld3D.js';
import { HoloFX } from '../src/components/HoloFX.js';
import { Preloader } from '../src/components/Preloader.js';
import { RevealOnScroll } from '../src/components/Reveal.js';
import { Tilt3D } from '../src/components/Tilt3D.js';
import { translate } from '../src/lib/i18n.js';
import { installDemoFetch } from '../src/demo/fixtures.js';

/** Design-preview build (`--mode demo`): browser API calls are answered by the bundled demo data. */
const DEMO = import.meta.env.MODE === 'demo';
if (DEMO && typeof window !== 'undefined') installDemoFetch();

function DemoBadge() {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <div className="demo-badge" role="note">
      <span className="demo-badge-dot" aria-hidden="true" />
      <span><strong>Design preview</strong> · booking &amp; sign-in go live when the backend is connected</span>
      <button type="button" onClick={() => setOpen(false)} aria-label="Hide this note">×</button>
    </div>
  );
}

/** Pages that render their own minimal chrome (sign-in flow): no preloader or footer, but the top navbar stays. */
const BARE = new Set(['/login']);

export function Layout({ children }: { children: ReactNode }) {
  const pageContext = usePageContext();
  const data = pageContext.data as { site?: PublicSiteBootstrap; locale?: 'en' | 'ta' } | undefined;
  const site = data?.site;
  const [offline, setOffline] = useState(false);

  // A fresh page load (open or reload) always shows the home page from the top, whatever URL it was on.
  // Sign-in, account and checkout are left alone so login links and payment returns keep working.
  // In-site link clicks are client-side navigations, so they are not affected.
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    const { pathname, search, hash } = window.location;
    // Kept on reload: sign-in, the account pages, and a checkout that is resuming a held booking's payment
    // (/checkout?booking=...). A fresh Review page (/checkout?stationId=...) goes home like every other page.
    if (/^\/(login|account)(\/|$)/.test(pathname)) return;
    if (pathname === '/checkout' && new URLSearchParams(search).has('booking')) return;
    if (pathname !== '/') {
      // Switch the address right away so a page's own redirect (e.g. checkout's sign-in check) sees we left.
      (window as { __gcsGoingHome?: boolean }).__gcsGoingHome = true;
      history.replaceState(history.state, '', '/');
      void navigate('/', { overwriteLastHistoryEntry: true }).finally(() => {
        // Let late sign-in checks from the abandoned page settle, then allow redirects again.
        setTimeout(() => ((window as { __gcsGoingHome?: boolean }).__gcsGoingHome = false), 1500);
      });
      return;
    }
    if (hash) history.replaceState(history.state, '', `/${search}`);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    if (import.meta.env.PROD && !DEMO && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  const chrome = site && !BARE.has(pageContext.urlPathname) && !pageContext.is404 && !pageContext.abortStatusCode;
  return (
    <div style={brandStyle(site?.branding)} className="site-bg flex min-h-dvh flex-col bg-bg text-ink">
      <RevealOnScroll />
      {/* Every page except the home world: live 3D corridor behind the content, holo-panels in front. */}
      {pageContext.urlPathname !== '/' && <InnerWorld3D path={pageContext.urlPathname} />}
      <HoloFX />
      <CursorFx />
      <Tilt3D />
      {chrome && <Preloader logo={site.branding?.logoUrl} name={site.tenant.name} />}
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-brand-action focus:px-4 focus:py-2">
        Skip to content
      </a>
      {(chrome || (site && BARE.has(pageContext.urlPathname))) && <Header site={site} />}
      {offline && (
        <p role="status" className="fixed inset-x-0 bottom-0 z-50 bg-warning px-4 py-2 text-center text-sm font-medium text-black">
          {translate(data?.locale ?? 'en', 'offline')}
        </p>
      )}
      <div className="world-content flex-1">
        <div key={pageContext.urlPathname} className={pageContext.urlPathname === '/' ? undefined : 'page-warp'}>{children}</div>
      </div>
      {DEMO && <DemoBadge />}
      {/* Signed-in customers: live session timer and pop-ups (reminder, started, time up, completed) on every page. */}
      {site && !DEMO && <LiveSession timeZone={site.tenant.timezone} />}
      {chrome && <Footer site={site} />}
    </div>
  );
}

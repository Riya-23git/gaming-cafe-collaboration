import { useEffect, useState, type ReactNode } from 'react';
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
import { IconArrow, IconGamepad } from '../src/components/gog/icons.js';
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

/** Phones: the gold "Book Your Gaming Slot Now" button sticks to the bottom of every page (the home page has its own),
 *  except where it does not fit: booking, checkout, account and sign-in. */
const NO_BOOK_BAR = /^\/(book|checkout|account|login)(\/|$)/;

/** Pages that render their own minimal chrome (sign-in flow): no preloader or footer, but the top navbar stays. */
const BARE = new Set(['/login']);

export function Layout({ children }: { children: ReactNode }) {
  const pageContext = usePageContext();
  const data = pageContext.data as { site?: PublicSiteBootstrap; locale?: 'en' | 'ta' } | undefined;
  const site = data?.site;
  const [offline, setOffline] = useState(false);

  // A reload or a link opened directly stays on that page (Pricing stays Pricing); the browser keeps the place.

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
      {chrome && pageContext.urlPathname !== '/' && !NO_BOOK_BAR.test(pageContext.urlPathname) && (
        <div className="gog-bookbar gog-bookbar-all">
          <a href="/book" className="gog-btn gog-btn-gold gog-bookbar-btn"><IconGamepad className="gog-bookbar-ic" />Book Your Gaming Slot Now<IconArrow className="gog-btn-ic" /></a>
        </div>
      )}
      {DEMO && <DemoBadge />}
      {/* Signed-in customers: live session timer and pop-ups (reminder, started, time up, completed) on every page. */}
      {site && !DEMO && <LiveSession timeZone={site.tenant.timezone} />}
      {chrome && <Footer site={site} />}
    </div>
  );
}

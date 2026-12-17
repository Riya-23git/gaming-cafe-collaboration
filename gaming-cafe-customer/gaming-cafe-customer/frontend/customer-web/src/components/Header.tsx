import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { createPortal } from 'react-dom';
import { usePageContext } from 'vike-react/usePageContext';
import type { PublicSiteBootstrap } from '@gcs/types';
import { useT, type MsgKey } from '../lib/i18n.js';
import { can3D, getViewMode, setViewMode, type ViewMode } from '../lib/view-mode.js';

interface NavItem {
  href: string;
  key: MsgKey;
  show: boolean;
  primary?: boolean;
}

export function navItems(site: PublicSiteBootstrap): NavItem[] {
  const s = site.sections;
  const offers =
    ((site.content.offers as { items?: unknown[] } | undefined)?.items?.length ?? 0) > 0 ||
    s.memberships;
  const all: NavItem[] = [
    { href: '/', key: 'nav_home', show: true, primary: true },
    { href: '/stations', key: 'nav_setups', show: true, primary: true },
    // Games opens /games: only the games section (same bento + Right Now as the home page) and the footer.
    { href: '/games', key: 'nav_games', show: s.games, primary: true },
    { href: '/pricing', key: 'nav_pricing', show: true, primary: true },
    { href: '/menu', key: 'nav_menu', show: s.menu, primary: true },
    { href: '/tournaments', key: 'nav_tournaments', show: s.tournaments, primary: true },
    { href: '/events', key: 'nav_events', show: s.events, primary: true },
    // The game pass offer (picture, ticket, Use game pass), shown in every view while a pass is on the website.
    // "Offers" opens the game pass offer page (with a notification dot); the older offers page is linked only when no pass is on show.
    { href: '/new-offer', key: 'nav_offers', show: s.memberships, primary: true },
    { href: '/offers', key: 'nav_offers', show: offers && !s.memberships },
    { href: '/gallery', key: 'nav_gallery', show: s.gallery },
    { href: '/blog', key: 'nav_blog', show: s.blog },
    { href: '/contact', key: 'nav_contact', show: true, primary: true },
  ];
  return all.filter((i) => i.show);
}

/** Line icons for the phone menu (24×24, drawn with the current colour). */
const ic = (...d: string[]) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {d.map((x) => (x.startsWith('c:') ? <circle key={x} cx={x.split(':')[1]} cy={x.split(':')[2]} r={x.split(':')[3]} /> : <path key={x} d={x} />))}
  </svg>
);
const MENU_ICON: Record<string, React.ReactNode> = {
  '/': ic('M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'),
  '/stations': ic('M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z', 'c:12:12:3'),
  '/games': ic('M6 11h4M8 9v4M15 12h.01M18 10h.01', 'M17.32 5H6.68a4 4 0 0 0-3.98 3.59C2.6 9.42 2 14.46 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.41-1.41A2 2 0 0 1 9.83 16h4.34a2 2 0 0 1 1.41.59L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.55-.6-6.58-.7-7.26A4 4 0 0 0 17.32 5z'),
  '/pricing': ic('M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z', 'c:7.5:7.5:1'),
  '/menu': ic('M2.5 11a6 5 0 0 1 12 0z', 'M2.5 14h12', 'M3 17h11v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M16.5 9h5l-1.2 11.5h-2.6z', 'M19 9l1-5 1.5-.5'),
  '/offers': ic('M3 8h18v4H3zM12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7', 'M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5'),
  '/tournaments': ic('M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22M18 2H6v7a6 6 0 0 0 12 0z'),
  '/events': ic('M5.8 11.3 2 22l10.7-3.79', 'M11 13c1.93 1.93 2.83 4.17 2 5-.83.83-3.07-.07-5-2s-2.83-4.17-2-5 3.07.07 5 2z', 'M15 2h.01M22 8h.01M22 20h.01M4 3h.01', 'M22 2l-2.24.75a2.9 2.9 0 0 0-1.96 3.12c.1.86-.57 1.63-1.45 1.63h-.38c-.86 0-1.6.6-1.76 1.44L14 10'),
  '/gallery': ic('M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'c:9:9:2', 'm21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21'),
  '/blog': ic('M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zM22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'),
  '/contact': ic('M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z'),
  '/account': ic('M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'c:12:7:4'),
};

/** Home page section ids that light up a nav item while on screen (nav href -> section id). */
const SECTION_OF: Record<string, string> = { '/games': 'games', '/pricing': 'pricing', '/menu': 'menu', '/contact': 'visit' };
const HOME_SECTIONS = Object.values(SECTION_OF);

function setCookie(name: string, value: string) {
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** Language switcher (English / தமிழ்) is hidden: the site is English only. Set to true to bring it back. */
const SHOW_TAMIL = false;

export function Header({ site }: { site: PublicSiteBootstrap }) {
  const t = useT();
  const { urlPathname } = usePageContext();
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLUListElement>(null);
  // 3D View / Classic View switch (shown only where the 3D world can run; decided in the browser)
  const [view, setView] = useState<{ mode: ViewMode; ok: boolean } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('view');
    const mode: ViewMode = q === '3d' ? '3d' : q === 'classic' ? 'classic' : getViewMode();
    try {
      if (q === '3d' || q === 'classic') window.localStorage.setItem('gcs-world', q);
    } catch {
      /* ignore */
    }
    if (q) {
      // the choice is saved: show a clean address again
      const u = new URL(window.location.href);
      u.searchParams.delete('view');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
    setView({ mode, ok: can3D() });
  }, []);
  const viewBtn = view?.ok ? (
    <button
      type="button"
      className={`view-toggle${view.mode === '3d' ? ' is-3d' : ''}`}
      onClick={() => setViewMode(view.mode === '3d' ? 'classic' : '3d')}
      aria-label={view.mode === '3d' ? 'Switch to the classic design' : 'Switch to the 3D design'}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="view-toggle-icon">
        {view.mode === '3d' ? (
          <path d="M4 5h16v4H4zM4 11h7v8H4zM13 11h7v8h-7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        ) : (
          <path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4zM12 12l8-4.6M12 12 4 7.4M12 12v9.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        )}
      </svg>
      <span>{view.mode === '3d' ? 'Classic View' : '3D View'}</span>
    </button>
  ) : null;
  const pillRef = useRef<HTMLLIElement>(null);
  /** Gold highlight that glides under the hovered link and rests on the current page's link. */
  const placePill = (target: HTMLElement | null) => {
    const pill = pillRef.current;
    const nav = navRef.current;
    if (!pill || !nav) return;
    const el = target ?? nav.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!el) {
      pill.style.opacity = '0';
      return;
    }
    pill.style.opacity = '1';
    pill.style.width = `${el.offsetWidth}px`;
    pill.style.transform = `translateX(${el.offsetLeft}px)`;
  };
  // rest on the current page after each navigation (and once fonts have settled)
  useEffect(() => {
    placePill(null);
    const t = window.setTimeout(() => placePill(null), 400);
    return () => window.clearTimeout(t);
  });
  const items = navItems(site);
  const primary = items.filter((i) => i.primary);
  const brand = (site.content.footer as { brandName?: string } | undefined)?.brandName?.trim() || 'God of Gamers';

  // On the home page the nav item of the section on screen is highlighted (Games, Pricing, Food & drinks);
  // "Home" the rest of the time.
  const [onSection, setOnSection] = useState<string | null>(null);
  useEffect(() => {
    const onScroll = () => {
      setSolid(window.scrollY > 24);
      let hit: string | null = null;
      if (urlPathname === '/') {
        for (const id of HOME_SECTIONS) {
          const r = document.getElementById(id)?.getBoundingClientRect();
          if (r && r.top < window.innerHeight * 0.45 && r.bottom > 120) hit = id;
        }
      }
      setOnSection(hit);
    };
    onScroll();
    const late = setTimeout(onScroll, 400); // after a /#games jump finishes
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('hashchange', onScroll);
    return () => {
      clearTimeout(late);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('hashchange', onScroll);
    };
  }, [urlPathname]);

  useEffect(() => setOpen(false), [urlPathname]);

  useEffect(() => {
    if (!open) return;
    const toggle = toggleRef.current;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    drawerRef.current?.querySelector<HTMLElement>('a,button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
      if (e.key === 'Tab' && drawerRef.current) {
        const f = [...drawerRef.current.querySelectorAll<HTMLElement>('a,button,select')];
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
      toggle?.focus();
    };
  }, [open]);

  const isActive = (href: string) => {
    const sec = SECTION_OF[href];
    if (sec && urlPathname === '/' && onSection) return onSection === sec;
    if (href === '/') return urlPathname === '/' && !onSection;
    return urlPathname === href || urlPathname.startsWith(`${href}/`);
  };
  const switchLang = (l: string) => {
    setCookie('gcs_lang', l);
    const u = new URL(window.location.href);
    u.searchParams.delete('lang');
    window.location.assign(u.toString());
  };

  return (
    <header
      className={`gog-header fixed inset-x-0 top-0 z-40 transition-[background-color,border-color,backdrop-filter] duration-300 ${solid || open ? 'is-solid border-b border-line/70 bg-bg/85 backdrop-blur-xl' : 'border-b border-transparent'}`}
    >
      <div className="gog-header-row mx-auto flex h-16 max-w-7xl items-center gap-6 px-5 md:h-18 md:px-8">
        {/* The logo is not a link (Home is in the nav). */}
        <div
          className="gog-header-logo flex shrink-0 items-center gap-3 font-heading text-lg font-bold tracking-tight"
          role="img"
          aria-label={site.tenant.name}
        >
          {/* Brand lettering in place of the logo image: "GOD OF GAMERS" in the logo's chrome-silver block letters,
              "PLAYING ARENA" in gold between gold bars (Website → Footer → Brand name in the admin). The aria-label on
              this box announces the cafe name, so the lettering itself is hidden from screen readers. */}
          <b className="nav-brand" aria-hidden>
            <span className="nav-brand-name">{brand}</span>
            <span className="nav-brand-sub"><i />Playing Arena<i /></span>
          </b>
        </div>

        <nav aria-label="Main" className="ml-auto hidden lg:block">
          <ul ref={navRef} className="nav-track flex items-center gap-1 text-sm" onMouseLeave={() => placePill(null)}>
            <li aria-hidden className="nav-pill" ref={pillRef} />
            {primary.map((i) => (
              <li key={i.href}>
                <a
                  href={i.href}
                  aria-current={isActive(i.href) ? 'page' : undefined}
                  className={`rounded-full px-3 py-2 transition-colors hover:text-ink ${isActive(i.href) ? 'text-ink' : 'text-muted'}`}
                  onMouseEnter={(e) => placePill(e.currentTarget)}
                  onFocus={(e) => placePill(e.currentTarget)}
                >
                  {t(i.key)}
                  {i.href === '/new-offer' && <><span className="nav-dot" aria-hidden /><span className="sr-only"> (new offer)</span></>}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="gog-header-actions ml-auto flex items-center gap-2 lg:ml-0">
          {viewBtn}
          {SHOW_TAMIL && (
            <button
              type="button"
              onClick={() => switchLang(t.locale === 'ta' ? 'en' : 'ta')}
              className="hidden rounded-full px-3 py-2 text-sm text-muted hover:text-ink sm:block"
              aria-label={`${t('language')}: ${t.locale === 'ta' ? 'English' : 'தமிழ்'}`}
              lang={t.locale === 'ta' ? 'en' : 'ta'}
            >
              {t.locale === 'ta' ? 'EN' : 'தமிழ்'}
            </button>
          )}
          <a
            href="/account"
            className="hidden rounded-full px-3 py-2 text-sm text-muted hover:text-ink sm:block"
          >
            {t('nav_account')}
          </a>
          {/* Live session timer (LiveSession puts it here while a session is on) */}
          <span id="ls-nav-slot" className="ls-nav-slot" />
          {/* No "Book now" button in the bar: booking is in the menu drawer and the page buttons. */}
          <button
            ref={toggleRef}
            type="button"
            className="gog-header-toggle grid h-10 w-10 place-items-center rounded-full border border-line lg:hidden"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? t('menu_close') : t('menu_open')}
            onClick={() => setOpen((o) => !o)}
          >
            {/* three gold bars that fold into an X (styles.css .mnav-bars) */}
            <span className={`mnav-bars${open ? ' is-open' : ''}`} aria-hidden><i /><i /><i /></span>
          </button>
        </div>
      </div>

      {/* Phone / tablet menu: a gold-edged panel over the page with a card for each link (icon, name, round arrow);
          the current page is the gold card. Rendered on <body> so the header's blur cannot clip it. */}
      {open &&
        createPortal(
          <div className="mnav2-backdrop lg:hidden" onClick={() => setOpen(false)}>
            <div
              ref={drawerRef}
              id="site-menu"
              role="dialog"
              aria-modal="true"
              aria-label={t('menu_open')}
              className="mnav2"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mnav2-top">
                <button type="button" className="mnav2-close" aria-label={t('menu_close')} onClick={() => setOpen(false)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
                </button>
                <b className="nav-brand mnav2-brand" aria-hidden>
                  <svg className="mnav2-crown" viewBox="0 0 40 16"><path d="M3 14 1 3l9 6 10-8 10 8 9-6-2 11z" /></svg>
                  <span className="nav-brand-name">{brand}</span>
                  <span className="nav-brand-sub"><i />Playing Arena<i /></span>
                </b>
              </div>
              <ul className="mnav2-list">
                {/* Phone menu: the game pass offer shows as "Offers" with a notification dot. */}
                {[...items, { href: '/account', key: 'nav_account' as MsgKey, show: true }].map((i, n) => (
                  <li key={i.href} style={{ ['--n' as string]: n } as React.CSSProperties}>
                    <a href={i.href} aria-current={isActive(i.href) ? 'page' : undefined} className="mnav2-item">
                      <span className="mnav2-ic">
                        {MENU_ICON[i.href === '/new-offer' ? '/offers' : i.href]}
                        {i.href === '/new-offer' && <span className="mnav2-dot" aria-hidden />}
                      </span>
                      <span className="mnav2-txt">{t(i.key)}</span>
                      {i.href === '/new-offer' && <span className="sr-only"> (new offer)</span>}
                      {i.href === '/offers' && <span className="mnav2-hot">HOT</span>}
                      <span className="mnav2-go" aria-hidden>
                        <svg viewBox="0 0 24 24"><path d="M10 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              <div className="mnav2-foot">
                {viewBtn}
                <a href="/book" className="mnav2-book">{t('nav_book')}</a>
              </div>
              {SHOW_TAMIL && (
                <div className="mt-6 flex gap-2" role="group" aria-label={t('language')}>
                  {(['en', 'ta'] as const).map((l) => (
                    <button
                      key={l}
                      type="button"
                      lang={l}
                      aria-pressed={t.locale === l}
                      onClick={() => switchLang(l)}
                      className={`rounded-full border px-4 py-2 text-sm ${t.locale === l ? 'border-brand-2 text-ink' : 'border-line text-muted'}`}
                    >
                      {l === 'ta' ? 'தமிழ்' : 'English'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </header>
  );
}

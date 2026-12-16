import { useEffect, useRef, useState } from 'react';
import type React from 'react';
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
    { href: '/offers', key: 'nav_offers', show: offers },
    { href: '/gallery', key: 'nav_gallery', show: s.gallery },
    { href: '/blog', key: 'nav_blog', show: s.blog },
    { href: '/contact', key: 'nav_contact', show: true, primary: true },
  ];
  return all.filter((i) => i.show);
}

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
            aria-controls="site-drawer"
            aria-label={open ? t('menu_close') : t('menu_open')}
            onClick={() => setOpen((o) => !o)}
          >
            {/* three gold bars that fold into an X (styles.css .mnav-bars) */}
            <span className={`mnav-bars${open ? ' is-open' : ''}`} aria-hidden><i /><i /><i /></span>
          </button>
        </div>
      </div>

      {open && (
        <div
          ref={drawerRef}
          id="site-drawer"
          role="dialog"
          aria-modal="true"
          aria-label={t('menu_open')}
          className="drawer-in h-[calc(100dvh-4rem)] overflow-y-auto border-t border-line bg-bg px-5 pb-10 pt-4 lg:hidden"
        >
          <ul className="divide-y divide-line/60">
            {items.map((i, n) => (
              <li key={i.href} style={{ ['--n' as string]: n } as React.CSSProperties}>
                <a
                  href={i.href}
                  aria-current={isActive(i.href) ? 'page' : undefined}
                  className="flex items-center justify-between py-4 font-heading text-2xl font-semibold"
                >
                  <span className="mnav-txt">{t(i.key)}</span>
                </a>
              </li>
            ))}
            <li>
              <a href="/account" aria-current={isActive('/account') ? 'page' : undefined} className="flex py-4 font-heading text-2xl font-semibold">
                <span className="mnav-txt">{t('nav_account')}</span>
              </a>
            </li>
          </ul>
          {viewBtn && <div className="drawer-view">{viewBtn}</div>}
          <a href="/book" className="drawer-book mt-8 flex w-full items-center justify-center rounded-full bg-brand-action px-6 py-4 font-semibold text-on-brand">
            {t('nav_book')}
          </a>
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
      )}
    </header>
  );
}

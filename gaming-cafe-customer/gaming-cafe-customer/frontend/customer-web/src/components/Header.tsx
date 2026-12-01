import { useEffect, useRef, useState } from 'react';
import { usePageContext } from 'vike-react/usePageContext';
import type { PublicSiteBootstrap } from '@gcs/types';
import { useT, type MsgKey } from '../lib/i18n.js';
import { IconCalendar } from './gog/icons.js';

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

export function Header({ site }: { site: PublicSiteBootstrap }) {
  const t = useT();
  const { urlPathname } = usePageContext();
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const items = navItems(site);
  const primary = items.filter((i) => i.primary);
  const logo = site.branding?.logoUrl;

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
          {/* With a logo the logo carries the name (the aria-label announces it), so the text is not repeated. */}
          {logo ? (
            <img src={logo} alt="" width={36} height={36} className="h-10 w-auto md:h-14" />
          ) : (
            <>
              <span
                aria-hidden
                className="grid h-9 w-9 place-items-center rounded-lg bg-brand-action font-stat text-xl leading-none text-on-brand"
              >
                {site.tenant.name.trim()[0]}
              </span>
              <span className="max-w-[9rem] truncate sm:max-w-[12rem]">{site.tenant.name}</span>
            </>
          )}
        </div>

        <nav aria-label="Main" className="ml-auto hidden lg:block">
          <ul className="flex items-center gap-1 text-sm">
            {primary.map((i) => (
              <li key={i.href}>
                <a
                  href={i.href}
                  aria-current={isActive(i.href) ? 'page' : undefined}
                  className={`rounded-full px-3 py-2 transition-colors hover:text-ink ${isActive(i.href) ? 'text-ink' : 'text-muted'}`}
                >
                  {t(i.key)}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="gog-header-actions ml-auto flex items-center gap-2 lg:ml-0">
          {site.tenant.supportedLocales.includes('ta') && (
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
          <a href="/book" className="gog-header-book">
            <IconCalendar className="gog-header-book-ic" />
            {t('nav_book_now')}
          </a>
          <button
            ref={toggleRef}
            type="button"
            className="gog-header-toggle grid h-10 w-10 place-items-center rounded-full border border-line lg:hidden"
            aria-expanded={open}
            aria-controls="site-drawer"
            aria-label={open ? t('menu_close') : t('menu_open')}
            onClick={() => setOpen((o) => !o)}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 18 18"
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              {open ? <path d="M4 4l10 10M14 4L4 14" /> : <path d="M2 5h14M2 9h14M2 13h9" />}
            </svg>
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
            {items.map((i) => (
              <li key={i.href}>
                <a
                  href={i.href}
                  aria-current={isActive(i.href) ? 'page' : undefined}
                  className="flex items-center justify-between py-4 font-heading text-2xl font-semibold"
                >
                  {t(i.key)}
                </a>
              </li>
            ))}
            <li>
              <a href="/account" className="flex py-4 font-heading text-2xl font-semibold">
                {t('nav_account')}
              </a>
            </li>
          </ul>
          <a href="/book" className="drawer-book mt-8 flex w-full items-center justify-center rounded-full bg-brand-action px-6 py-4 font-semibold text-on-brand">
            {t('nav_book')}
          </a>
          {site.tenant.supportedLocales.includes('ta') && (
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

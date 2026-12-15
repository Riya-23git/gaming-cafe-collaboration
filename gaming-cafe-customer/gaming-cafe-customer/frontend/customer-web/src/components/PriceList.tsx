import { useEffect, useId, useRef } from 'react';
import { DEFAULT_PRICE_LIST } from '@gcs/shared';
import type { PriceListContent } from '../lib/types.js';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

const calm = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Animation only while the price list is on screen: .is-armed on mount (the hidden start state needs JavaScript),
 * .is-in when the board scrolls a quarter of the way into view, and .is-in removed again once it has left the screen,
 * so it plays every time the section comes back and nothing keeps running off screen. Without JS, or with reduced
 * motion, the board just shows.
 */
function useBoardInView() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || calm() || !('IntersectionObserver' in window)) return;
    el.classList.add('is-armed');
    let poll = 0;
    // On a full page load the opening loader covers the page: start once it is fading away (max ~6 s), so the
    // animation is actually seen.
    const start = (tries = 0) => {
      if (document.querySelector('.preloader:not(.is-done)') && tries < 40) { poll = window.setTimeout(() => start(tries + 1), 150); return; }
      el.classList.add('is-in');
    };
    // Enter: the board's top is in the lower three quarters of the screen.
    const enter = new IntersectionObserver(([e]) => {
      if (e?.isIntersecting && !el.classList.contains('is-in')) { window.clearTimeout(poll); start(); }
    }, { rootMargin: '0px 0px -25% 0px' });
    // Leave: no part of the board is on screen any more -> reset for the next time.
    const leave = new IntersectionObserver(([e]) => {
      if (e && !e.isIntersecting) { window.clearTimeout(poll); el.classList.remove('is-in'); }
    });
    enter.observe(el);
    leave.observe(el);
    return () => { enter.disconnect(); leave.disconnect(); window.clearTimeout(poll); };
  }, []);
  return ref;
}

/**
 * Price as slot-machine reels: each digit is a strip 0–9 that rolls to its number when the board comes into view
 * (CSS .plx-reel). The real price is the accessible text; reels are decorative. Server render and no-JS show the
 * reels already on the number.
 */
function SlotNum({ value }: { value: number }) {
  const text = rupees(value);
  let n = 0;
  return (
    <>
      <span className="sr-only">{text}</span>
      <span className="plx-slot" aria-hidden>
        {[...text].map((ch, k) => {
          if (!/\d/.test(ch)) return <span key={k} className="plx-ch">{ch}</span>;
          const d = Number(ch);
          n += 1;
          return (
            <span key={k} className="plx-win" style={{ ['--d' as string]: d, ['--k' as string]: n }}>
              <span className="plx-reel">{'01234567890123456789'.split('').map((x, j) => <span key={j}>{x}</span>)}</span>
              <span className="plx-size">{ch}</span>
            </span>
          );
        })}
      </span>
    </>
  );
}

/**
 * "PRICE LIST" board: brand logo, a gold banner, then one card per group size (person icons, "N PERSONS") with a
 * 30-minute and a 1-hour price. Prices come from Cafe Admin → Website → Price list.
 */
export function PriceList({ list, logoUrl, cafeName, bare = false }: { list?: PriceListContent | null; logoUrl?: string | null; cafeName: string; /** Home page: banner and cards only. */ bare?: boolean }) {
  const data = list?.items?.length ? list : DEFAULT_PRICE_LIST;
  const all = [...data.items].sort((a, b) => a.players - b.players);
  // Home page: only the first 4 cards (one row). The Pricing page shows every group size.
  const items = bare ? all.slice(0, 4) : all;
  const title = data.title?.trim() || 'Price list';
  const ref = useBoardInView();
  return (
    <section ref={ref} className={`pl${bare ? ' pl-bare' : ''}`} aria-labelledby="pl-title" id={bare ? 'pricing' : undefined}>
      {!bare && <div className="pl-top">
        <Pad side="left" />
        {logoUrl ? <img className="pl-logo" src={logoUrl} alt={cafeName} /> : <p className="pl-name">{cafeName}</p>}
        <Pad side="right" />
      </div>}
      <h2 id="pl-title" className="pl-banner">
        <span className="pl-stripes" aria-hidden />
        <span className="pl-banner-text">{title}</span>
        <span className="pl-stripes" aria-hidden />
      </h2>
      <ul className="pl-grid" style={{ ['--pl-n' as string]: Math.min(items.length, 4) }}>
        {items.map((it, i) => {
          const body = (
            <>
              <div className="pl-people" aria-hidden>
                <People n={it.players} />
              </div>
              <h3 className="pl-who">{it.players} {it.players === 1 ? 'Person' : 'Persons'}</h3>
              <div className="pl-rows">
                <p className="pl-price">
                  <span className="pl-price-in">
                    <span className="pl-dur">30 Minutes</span>
                    <span className="pl-amt"><b className="pl-num"><SlotNum value={it.price30} /></b></span>
                  </span>
                </p>
                <p className="pl-price">
                  <span className="pl-price-in">
                    <span className="pl-dur">1 Hour</span>
                    <span className="pl-amt"><b className="pl-num"><SlotNum value={it.price60} /></b></span>
                  </span>
                </p>
              </div>
            </>
          );
          // Home page: the whole card opens the Pricing page.
          return (
            <li key={it.players} className="pl-cell" style={{ ['--i' as string]: i }}>
              {bare ? <a href="/pricing" className="pl-card" aria-label={`${it.players} ${it.players === 1 ? 'person' : 'persons'}: see the price list`}>{body}</a> : <div className="pl-card">{body}</div>}
            </li>
          );
        })}
      </ul>
      {!bare && <a href="/book" className="pl-cta">Book your slot</a>}
    </section>
  );
}

/** A huddled group of gold busts, like the printed price list: the people overlap, and the middle ones stand
 *  a little taller and in front. */
function People({ n }: { n: number }) {
  const count = Math.max(1, Math.min(n, 6));
  const mid = (count - 1) / 2;
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const head = `plh-${uid}`;
  const body = `plb-${uid}`;
  return (
    <span className="pl-group">
      {/* Shared glossy-gold paints: bright highlight top-left, deep amber at the bottom. */}
      <svg width="0" height="0" className="pl-defs" aria-hidden focusable="false">
        <defs>
          <radialGradient id={head} cx="0.38" cy="0.3" r="0.75">
            <stop offset="0" stopColor="#fff7c4" />
            <stop offset="0.35" stopColor="#ffd34a" />
            <stop offset="0.75" stopColor="#e39a12" />
            <stop offset="1" stopColor="#9a5704" />
          </radialGradient>
          <radialGradient id={body} cx="0.4" cy="0.15" r="0.95">
            <stop offset="0" stopColor="#ffe991" />
            <stop offset="0.35" stopColor="#f7bd2c" />
            <stop offset="0.75" stopColor="#cf810a" />
            <stop offset="1" stopColor="#7e4503" />
          </radialGradient>
        </defs>
      </svg>
      {Array.from({ length: count }, (_, i) => {
        const away = Math.abs(i - mid);
        const big = count > 2 && away < 1;
        return (
          <svg
            key={i}
            viewBox="0 0 24 24"
            className={`pl-person${big ? ' is-big' : ''}`}
            style={{ zIndex: 10 - Math.round(away * 2), ['--j' as string]: i }}
            focusable="false"
          >
            <circle cx="12" cy="7" r="4.6" fill={`url(#${head})`} />
            <path d="M2.5 24c0-6.2 4.2-10.4 9.5-10.4s9.5 4.2 9.5 10.4z" fill={`url(#${body})`} />
          </svg>
        );
      })}
    </span>
  );
}

/** Gold-trimmed game controller drawn in SVG (decoration beside the logo). */
function Pad({ side }: { side: 'left' | 'right' }) {
  return (
    <svg className={`pl-pad pl-pad-${side}`} viewBox="0 0 120 80" aria-hidden focusable="false">
      <defs>
        <linearGradient id={`plg-${side}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="1" stopColor="#b8780f" />
        </linearGradient>
      </defs>
      <path d="M30 14h60c14 0 22 10 26 26l3 16c2 12-8 20-18 14l-14-10H33l-14 10C9 76-1 68 1 56l3-16C8 24 16 14 30 14z" fill="#141010" stroke={`url(#plg-${side})`} strokeWidth="3" />
      <path d="M26 34v14M19 41h14" stroke={`url(#plg-${side})`} strokeWidth="4" strokeLinecap="round" />
      <circle cx="88" cy="34" r="3.6" fill="#ffe08a" /><circle cx="96" cy="41" r="3.6" fill="#ffe08a" /><circle cx="80" cy="41" r="3.6" fill="#ffe08a" /><circle cx="88" cy="48" r="3.6" fill="#ffe08a" />
      <circle cx="46" cy="52" r="7" fill="#221a14" stroke="#c8902a" strokeWidth="2" /><circle cx="74" cy="52" r="7" fill="#221a14" stroke="#c8902a" strokeWidth="2" />
    </svg>
  );
}

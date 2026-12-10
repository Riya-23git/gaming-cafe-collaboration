import { useEffect, useState } from 'react';
import { navigate } from 'vike/client/router';
import { api, ApiClientError } from '../services/api.js';
import { inr } from '../lib/format.js';
import { clearCart, useFoodCart } from '../lib/food-cart.js';
import { useT } from '../lib/i18n.js';
import type { MenuCategory } from '../lib/types.js';
import { Img } from './Img.js';
import { keepStationToast } from './Toast.js';

/** Emoji + glow colour per item, guessed from the item / category name (used when an item has no photo). */
const KINDS: Array<{ re: RegExp; icon: string; tone: string }> = [
  { re: /combo/i, icon: '🍱', tone: '250 204 21' },
  { re: /soda|cola|coke|sprite|lime|juice|soft/i, icon: '🥤', tone: '34 197 94' },
  { re: /coffee|tea|latte|bever/i, icon: '☕', tone: '217 119 6' },
  { re: /energy|monster|red bull/i, icon: '⚡', tone: '132 204 22' },
  { re: /noodle|maggi|ramen/i, icon: '🍜', tone: '239 68 68' },
  { re: /fries|chip|lays|pringles/i, icon: '🍟', tone: '250 204 21' },
  { re: /nugget|chicken|burger|sandwich/i, icon: '🍗', tone: '249 115 22' },
  { re: /snack/i, icon: '🍿', tone: '239 68 68' },
];
const kindOf = (name: string) => KINDS.find((k) => k.re.test(name)) ?? { icon: '🍿', tone: '246 196 83' };

/**
 * "Cafe Menu": category filter chips over a grid of item cards (photo, name, price, description). "+ Add" puts
 * the item in the food cart (then a − qty + stepper); a bar at the bottom shows the cart and leads to booking,
 * where checkout adds the food to the game amount. `linkTo` (e.g. "/menu") makes the photo and name open that
 * page filtered to the item's category.
 */
export function MenuCarousel({ cats, title: titleProp, as = 'h2', linkTo, variant = 'grid' }: { cats: MenuCategory[]; title?: string; as?: 'h1' | 'h2'; linkTo?: string; variant?: 'grid' | 'carousel' }) {
  const t = useT();
  const title = titleProp ?? t('cm_title');
  const [cart, setQty] = useFoodCart();
  const [filter, setFilter] = useState<string>('all');
  // Came here from checkout ("Add food & snacks")? Then Next goes back to that Review page.
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get('return') ?? '';
    setBack(/^\/checkout\?[^\s]*$/.test(r) ? r : null);
    // Came from "Order food to your station" on a running session: the picks are sent straight to the kitchen.
    const st = new URLSearchParams(window.location.search).get('station') ?? '';
    setStation(/^[A-Za-z0-9_-]{6,40}$/.test(st) ? st : null);
  }, []);
  const [station, setStation] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Open on a category when the URL says so (/menu#menu-snacks).
  useEffect(() => {
    const slug = window.location.hash.replace(/^#menu-/, '');
    if (slug && cats.some((c) => c.slug === slug)) setFilter(slug);
  }, [cats]);

  const all = cats.flatMap((c) => c.menuItems.map((i) => ({ ...i, cat: c.name, catSlug: c.slug })));
  if (!all.length) return null;
  const items = filter === 'all' ? all : all.filter((i) => i.catSlug === filter);
  const count = Object.values(cart).reduce((s, q) => s + q, 0);
  const total = all.reduce((s, i) => s + (cart[i.id] ?? 0) * Number(i.price), 0);

  const sendToStation = async () => {
    if (!station || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const food = all.filter((i) => (cart[i.id] ?? 0) > 0).map((i) => ({ menuItemId: i.id, quantity: cart[i.id]! }));
      const r = await api.post<{ orderNumber: string; total: string }>(`/api/v1/me/bookings/${station}/food`, { food });
      clearCart();
      keepStationToast({ title: 'Food order confirmed', body: `Order ${r.orderNumber} · ${inr(r.total)} sent to the kitchen. It is added to your bill.` });
      void navigate(`/account/bookings/${station}`);
    } catch (e) {
      setSendError(e instanceof ApiClientError ? e.message : 'Could not send the order. Please try again.');
      setSending(false);
    }
  };

  if (variant === 'carousel') return <Strip all={all} title={title} as={as} linkTo={linkTo} />;
  const Title = as;
  const words = title.trim().split(/\s+/);
  const last = words.pop() ?? '';
  const first = words.join(' ');
  return (
    <section className="cm" aria-labelledby="cm-title" id="cafe-menu">
      <div className="cm-head">
        <Title id="cm-title" className="cm-title">{first} <span>{last}</span></Title>
        <p className="cm-sub">{t('cm_sub')}</p>
      </div>

      {station && (
        <p className="cm-station" role="note">
          <span aria-hidden>🎮</span>
          <span>Ordering to your station. Pick your food, then tap <b>Order</b>. You pay at the counter.</span>
          <a href={`/account/bookings/${station}`}>Back to my session</a>
        </p>
      )}

      <div className="cm-chips" role="tablist" aria-label="Menu categories">
        <button type="button" role="tab" aria-selected={filter === 'all'} className={`cm-chip${filter === 'all' ? ' is-on' : ''}`} onClick={() => setFilter('all')}><span aria-hidden>🎮</span>{t('cm_all')}</button>
        {cats.filter((c) => c.menuItems.length).map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={filter === c.slug} className={`cm-chip${filter === c.slug ? ' is-on' : ''}`} onClick={() => setFilter(c.slug)}>
            <span aria-hidden>{kindOf(c.name).icon}</span>{c.name}
          </button>
        ))}
      </div>

      <ul className="cm-grid" aria-live="polite">
        {items.map((i, n) => {
          const k = kindOf(`${i.name} ${i.cat}`);
          const to = linkTo ? `${linkTo}#menu-${i.catSlug}` : null;
          const q = cart[i.id] ?? 0;
          const media = (
            <div className="cm-media">
              {i.imageUrl ? (
                <Img src={i.imageUrl} alt={i.name} sizes="260px" width={400} height={400} className="cm-photo" />
              ) : (
                <div className="cm-art" aria-hidden="true">
                  <span className="cm-art-icon">{k.icon}</span>
                  <span className="cm-art-cat">{i.cat}</span>
                </div>
              )}
              {i.isVeg !== null && <span className={`cm-veg ${i.isVeg ? 'is-veg' : 'is-nonveg'}`} role="img" aria-label={i.isVeg ? 'Vegetarian' : 'Non-vegetarian'} />}
              {!i.isAvailable && <span className="cm-off">{t('unavailable')}</span>}
              {q > 0 && <span className="cm-badge">{t('cm_added', { n: q })}</span>}
            </div>
          );
          return (
            <li key={`${filter}-${i.id}`} className={`cm-card${i.isAvailable ? '' : ' is-off'}${q > 0 ? ' is-in' : ''}`} style={{ ['--tone' as string]: k.tone, animationDelay: `${Math.min(n, 8) * 60}ms` }}>
              {to ? <a href={to} tabIndex={-1} aria-hidden="true">{media}</a> : media}
              <div className="cm-body">
                <h3 className="cm-name">{to ? <a href={to}>{i.name}</a> : i.name}</h3>
                <p className="cm-price">{inr(i.price)}</p>
                {i.description && <p className="cm-desc">{i.description}</p>}
                {!i.isAvailable ? (
                  <span className="cm-add is-disabled" aria-disabled="true">{t('unavailable')}</span>
                ) : q === 0 ? (
                  <button type="button" className="cm-add" onClick={() => setQty(i.id, 1)} aria-label={`Add ${i.name}`}>{t('cm_add')}</button>
                ) : (
                  <div className="cm-qty" role="group" aria-label={`Quantity of ${i.name}`}>
                    <button type="button" onClick={() => setQty(i.id, q - 1)} aria-label={`Remove one ${i.name}`}>−</button>
                    <span aria-live="polite">{q}</span>
                    <button type="button" onClick={() => setQty(i.id, q + 1)} disabled={q >= 20} aria-label={`Add one ${i.name}`}>+</button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {/* Your picks: every selected item with its price and quantity, the total, and Next (back to Review when
          the visitor came from checkout, otherwise on to booking). */}
      {(count > 0 || back || station) && (
        <aside className="cm-picks" aria-labelledby="cm-picks-title">
          <div className="cm-picks-head">
            <h3 id="cm-picks-title"><span aria-hidden>🛒</span>{t('cm_picks')}</h3>
            <span>{t(count === 1 ? 'cm_item' : 'cm_items', { n: count })}</span>
          </div>
          {count > 0 ? (
            <ul className="cm-picks-list">
              {all.filter((i) => (cart[i.id] ?? 0) > 0).map((i) => (
                <li key={i.id}>
                  <span className="cm-picks-name">{i.name}</span>
                  <span className="cm-picks-unit">{inr(i.price)}</span>
                  <span className="cm-picks-qty" role="group" aria-label={`Quantity of ${i.name}`}>
                    <button type="button" onClick={() => setQty(i.id, (cart[i.id] ?? 0) - 1)} aria-label={`Remove one ${i.name}`}>−</button>
                    <b>{cart[i.id]}</b>
                    <button type="button" onClick={() => setQty(i.id, (cart[i.id] ?? 0) + 1)} disabled={(cart[i.id] ?? 0) >= 20} aria-label={`Add one ${i.name}`}>+</button>
                  </span>
                  <span className="cm-picks-line">{inr(((cart[i.id] ?? 0) * Number(i.price)).toFixed(2))}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cm-picks-empty">{t('cm_empty')}</p>
          )}
          {station && sendError && <p className="cm-station-error" role="alert">{sendError}</p>}
          <div className={`cm-picks-foot${station ? ' is-station' : ''}`}>
            <p>{t('cm_total')} <strong>{inr(total.toFixed(2))}</strong></p>
            {station ? (
              <button type="button" className="cm-picks-next cm-station-order" disabled={sending || total <= 0} onClick={() => void sendToStation()}>
                {sending ? 'Sending…' : `Order for ${inr(total.toFixed(2))} (pay at the counter)`}
              </button>
            ) : (
              <a href={back ?? '/book'} className="cm-picks-next">{back ? t('cm_next_review') : t('cm_next_book')}</a>
            )}
          </div>
        </aside>
      )}
    </section>
  );
}

type StripItem = MenuCategory['menuItems'][number] & { cat: string; catSlug: string };

/**
 * Home page version: every item as a photo card (name + gold price) scrolling sideways in an endless loop;
 * hovering pauses it. With `linkTo` each card opens that page at the item's category.
 */
function Strip({ all, title, as, linkTo }: { all: StripItem[]; title: string; as: 'h1' | 'h2'; linkTo?: string | undefined }) {
  const t = useT();
  // Repeat so the strip is always wider than the screen, then double it for a seamless loop.
  const base = Array.from({ length: Math.max(1, Math.ceil(8 / all.length)) }, () => all).flat();
  const loop = [...base, ...base];
  const Title = as;
  const words = title.trim().split(/\s+/);
  const last = words.pop() ?? '';
  const first = words.join(' ');
  return (
    <section className="cm" aria-labelledby="cm-title">
      <div className="cm-head">
        <Title id="cm-title" className="cm-title">{first} <span>{last}</span></Title>
        <p className="cm-sub">{t('cm_sub')}</p>
      </div>
      <div className="cm-viewport">
        <ul className="cm-track" style={{ animationDuration: `${base.length * 4.5}s` }}>
          {loop.map((i, n) => {
            const k = kindOf(`${i.name} ${i.cat}`);
            const hidden = n >= base.length;
            return (
              <li key={`${i.id}-${n}`} className={`cm-card${i.isAvailable ? '' : ' is-off'}`} aria-hidden={hidden || undefined} style={{ ['--tone' as string]: k.tone }}>
                {linkTo && <a href={`${linkTo}#menu-${i.catSlug}`} className="cm-link" tabIndex={hidden ? -1 : undefined} aria-label={`${i.name}: see ${i.cat} on the menu`} />}
                <div className="cm-media">
                  {i.imageUrl ? (
                    <Img src={i.imageUrl} alt={hidden ? '' : i.name} sizes="260px" width={400} height={400} className="h-full w-full object-cover" />
                  ) : (
                    <div className="cm-art" aria-hidden="true">
                      <span className="cm-art-icon">{k.icon}</span>
                      <span className="cm-art-cat">{i.cat}</span>
                    </div>
                  )}
                  {i.isVeg !== null && <span className={`cm-veg ${i.isVeg ? 'is-veg' : 'is-nonveg'}`} aria-hidden="true" />}
                </div>
                {/* Home strip shows only the name; prices are on the Food & drinks page. */}
                <div className="cm-foot cm-foot-name">
                  <p className="cm-name">{i.name}</p>
                </div>
                {!i.isAvailable && <span className="cm-off">{t('unavailable')}</span>}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

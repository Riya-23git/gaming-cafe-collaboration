import { inr } from '../lib/format.js';
import type { MenuCategory } from '../lib/types.js';
import { Img } from './Img.js';

/** Icon, tile colour and a short line per kind of menu category (matched on the category name). */
const KINDS: Array<{ re: RegExp; icon: string; tone: string; blurb: string }> = [
  { re: /combo/i, icon: '🍱', tone: 'ad-tone-gold', blurb: 'Snack and drink together for the full game night.' },
  { re: /soft|soda|cola|juice/i, icon: '🥤', tone: 'ad-tone-green', blurb: 'Fizzy, cold and ready between matches.' },
  { re: /bever|drink|coffee|tea|shake/i, icon: '☕', tone: 'ad-tone-blue', blurb: 'Hot and cold drinks, served at your station.' },
  { re: /snack|fries|chip|bite|food/i, icon: '🍿', tone: 'ad-tone-red', blurb: 'Crunchy munchies to fuel your session.' },
];
const kindOf = (name: string) => KINDS.find((k) => k.re.test(name)) ?? { icon: '🎮', tone: 'ad-tone-pink', blurb: 'Fuel up while you play.' };

/**
 * "Gaming Add-ons": one card per menu category with up to three item tiles (the item's photo, or a neon tile with
 * its name and price), the category name, a short line and an item count that opens that category on /menu.
 */
export function AddonsBlock({ cats }: { cats: MenuCategory[] }) {
  return (
    <section className="ad" aria-labelledby="addons-title">
      <div className="mx-auto max-w-7xl px-5 md:px-8">
        <p className="ad-kicker">Enhance your session</p>
        <h2 id="addons-title" className="ad-title">Gaming <span>Add-ons</span></h2>
        <p className="ad-sub">Pick a category to see the full menu, served right at your station.</p>
        <ul className="ad-grid">
          {cats.map((c, ci) => {
            const k = kindOf(c.name);
            const items = c.menuItems.slice(0, 3);
            return (
              <li key={c.id} className={`ad-card ${k.tone}`} style={{ animationDelay: `${ci * 110}ms` }}>
                <a href={`/menu#menu-${c.slug}`} className="ad-link" aria-label={`${c.name}: ${c.menuItems.length} items`}>
                  <div className="ad-tiles" aria-hidden="true">
                    {items.map((i, ii) => (
                      <div key={i.id} className="ad-tile" style={{ animationDelay: `${ii * 0.6}s` }}>
                        {i.imageUrl ? (
                          <Img src={i.imageUrl} alt="" sizes="200px" width={300} height={300} className="h-full w-full object-cover" />
                        ) : (
                          <div className="ad-tile-art">
                            <span className="ad-tile-icon">{k.icon}</span>
                            <span className="ad-tile-name">{i.name}</span>
                            <span className="ad-tile-price">{inr(i.price)}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="ad-foot">
                    <div>
                      <h3 className="ad-name"><span aria-hidden>{k.icon}</span>{c.name}</h3>
                      <p className="ad-blurb">{k.blurb}</p>
                    </div>
                    <span className="ad-count">{c.menuItems.length} <span aria-hidden>→</span></span>
                  </div>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

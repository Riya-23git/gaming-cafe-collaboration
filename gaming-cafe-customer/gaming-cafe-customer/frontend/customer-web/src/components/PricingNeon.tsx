import { consoleLabel, inr, minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { PricingData } from '../lib/types.js';

const DAY = { ANY: 'day_any', WEEKDAY: 'day_weekday', WEEKEND: 'day_weekend', HOLIDAY: 'day_holiday' } as const;
/** Icon + accent per kind of time-based rate. */
const KIND: Record<string, { icon: string; tone: string }> = {
  HOLIDAY: { icon: '🎉', tone: 'pr-tone-gold' },
  WEEKEND: { icon: '🔥', tone: 'pr-tone-red' },
  WEEKDAY: { icon: '☀️', tone: 'pr-tone-green' },
  ANY: { icon: '🎮', tone: 'pr-tone-pink' },
};

/**
 * Neon pricing: a video-backed rate card per console (big price, off-peak hint, perks, book button) beside the
 * time-based rate cards. Used on /pricing (under the hero, `overlap`) and in the home page Pricing section.
 */
export function PricingNeon({ data, overlap = false }: { data: PricingData; overlap?: boolean }) {
  const t = useT();
  const lowestRule = data.rules.reduce<string | null>((m, r) => (m === null || Number(r.pricePerHour) < Number(m) ? r.pricePerHour : m), null);
  return (
    <div className={`pr-grid${overlap ? '' : ' pr-grid-flat'}`}>
      <ul className="pr-consoles">
        {data.consoles.map((c, i) => (
          <li key={c.consoleType} className="pr-console pr-in" style={{ animationDelay: `${120 + i * 120}ms` }}>
            <img className="pr-console-bg pr-console-img" src="/images/pricing-gamer.jpg" alt="" aria-hidden="true" loading="lazy" />
            <div className="pr-console-body">
              <p className="pr-badge">{t('pr_per_station')}</p>
              <h3 className="pr-console-name">{consoleLabel(c.consoleType)}</h3>
              <p className="pr-console-meta">{t(c.stations > 1 ? 'pr_stations' : 'pr_station', { n: c.stations })} · {t('pr_up_to', { n: c.maxPlayers })} {c.maxPlayers > 1 ? t('players') : t('player')}</p>
              <p className="pr-price">
                {c.from !== c.to && <span className="pr-price-from">{t('from')}</span>}
                <span className="pr-price-num">{inr(c.from)}</span>
                <span className="pr-price-per">{t('per_hour')}</span>
              </p>
              {lowestRule && Number(lowestRule) < Number(c.from) && <p className="pr-deal">{t('pr_offpeak')} <strong>{inr(lowestRule)}</strong>{t('per_hour')}</p>}
              <ul className="pr-perks">
                <li>{t('pr_perk_billing')}</li>
                <li>{t('pr_perk_players', { n: c.maxPlayers, players: c.maxPlayers > 1 ? t('players') : t('player') })}</li>
                <li>{t('pr_perk_total')}</li>
              </ul>
              <a href={`/book?consoleType=${encodeURIComponent(c.consoleType)}`} className="pr-cta">▶ {t('pr_book', { c: consoleLabel(c.consoleType) })}</a>
            </div>
          </li>
        ))}
      </ul>

      {data.rules.length > 0 && (
        <section className="pr-rules" aria-label={t('pr_rules')}>
          <h3 className="pr-rules-title pr-in" style={{ animationDelay: '200ms' }}>{t('pr_rules')}</h3>
          <p className="pr-rules-sub pr-in" style={{ animationDelay: '260ms' }}>{t('pr_rules_sub')}</p>
          <ul className="pr-rule-list">
            {data.rules.map((r, i) => {
              const k = KIND[r.dayType] ?? KIND.ANY!;
              return (
                <li key={r.id} className={`pr-rule ${k.tone} pr-in`} style={{ animationDelay: `${320 + i * 110}ms` }}>
                  <span className="pr-rule-icon" aria-hidden>{k.icon}</span>
                  <div className="pr-rule-text">
                    <p className="pr-rule-name">{r.name}</p>
                    <p className="pr-rule-when">
                      {[r.consoleType && consoleLabel(r.consoleType), r.dayType in DAY ? t(DAY[r.dayType as keyof typeof DAY]) : r.dayType, r.startMinute === 0 && r.endMinute >= 1440 ? t('all_day') : `${minuteLabel(r.startMinute)} ${t('to')} ${minuteLabel(r.endMinute % 1440)}`].filter(Boolean).join(' · ')}
                      {r.extraPlayerPerHour && Number(r.extraPlayerPerHour) > 0 ? ` · extra player ${inr(r.extraPlayerPerHour)}/hr` : ''}
                    </p>
                  </div>
                  <p className="pr-rule-price">{inr(r.pricePerHour)}<span>{t('per_hour')}</span></p>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

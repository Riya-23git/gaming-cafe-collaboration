import { useMemo, useRef, useState, type FormEvent } from 'react';
import { navigate } from 'vike/client/router';
import { addDaysIso } from '@gcs/shared';
import { durationLabel, fmtDate, minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { themeKey, themePosterUrl, themeVideoUrl } from '../lib/theme-video.js';
import type { Branch } from '../lib/types.js';
import { startOptions, type BookingRules, type QuickBookValues } from './QuickBook.js';
import { SlotTimeline } from './SlotTimeline.js';

/** Bookings are for 1 to 4 players. */
const PLAYERS = [1, 2, 3, 4];

/**
 * Booking page search in three steps: pick a game (cards with the game's clip), pick when (date chips, start time,
 * duration chips, 1-4 players), then search. Same query as QuickBook (GET /book?...), so results and checkout are
 * unchanged; it is still a plain GET form without JavaScript.
 */
export function BookingSteps({ branches, rules, games, today, nowMinute, initial }: {
  branches: Branch[];
  rules: BookingRules;
  games: string[];
  today: string;
  nowMinute: number;
  initial?: Partial<QuickBookValues>;
}) {
  const t = useT();
  const step = Math.max(15, rules.slotIncrementMinutes);
  const durations = useMemo(() => {
    const out: number[] = [];
    for (let d = Math.max(step, rules.minBookingMinutes); d <= Math.min(rules.maxBookingMinutes, 480); d += step) out.push(d);
    return out;
  }, [rules, step]);
  const dates = useMemo(() => Array.from({ length: Math.min(rules.maxAdvanceDays, 13) + 1 }, (_, i) => addDaysIso(today, i)), [today, rules.maxAdvanceDays]);

  const branchId = initial?.branchId ?? (branches.length === 1 ? branches[0]!.id : '');
  const [game, setGame] = useState(initial?.game && games.includes(initial.game) ? initial.game : '');
  const [duration, setDuration] = useState(initial?.durationMinutes && durations.includes(initial.durationMinutes) ? initial.durationMinutes : (durations.find((d) => d >= 60) ?? durations[0] ?? 60));
  const [date, setDate] = useState(() =>
    initial?.date && dates.includes(initial.date) ? initial.date : (dates.find((d) => startOptions(branches, branchId || undefined, d, today, nowMinute, duration).length > 0) ?? today),
  );
  const [players, setPlayers] = useState(Math.min(4, Math.max(1, initial?.players ?? 1)));
  const options = startOptions(branches, branchId || undefined, date, today, nowMinute, duration);
  const [start, setStart] = useState<number>(initial?.startMinute ?? -1);
  const startValue = options.includes(start) ? start : (options[0] ?? -1);

  const strip = useRef<HTMLDivElement>(null);
  const scrollDates = (dir: number) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.8, behavior: 'smooth' });

  const day = (d: string) => (d === today ? t('today') : d === addDaysIso(today, 1) ? t('tomorrow') : fmtDate(`${d}T12:00:00Z`, 'UTC', { weekday: 'short' }, t.locale));
  const dayNum = (d: string) => fmtDate(`${d}T12:00:00Z`, 'UTC', { day: 'numeric', month: 'short' }, t.locale);

  const [finding, setFinding] = useState(false);
  /**
   * With a game picked, look up the free station for it and go straight to checkout (Review); checkout sends
   * signed-out visitors to sign in and back. No game, nothing free or a lookup error: show the results on /book.
   */
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (startValue < 0 || finding) return;
    const slot = { date, startMinute: String(startValue), durationMinutes: String(duration), players: String(players) };
    const p = new URLSearchParams(slot);
    if (game) p.set('game', game);
    if (branchId) p.set('branchId', branchId);
    if (initial?.consoleType) p.set('consoleType', initial.consoleType);
    // Straight to Review: the chosen game's free station, or (Any game) the first free one.
    setFinding(true);
    try {
      const q = new URLSearchParams({ ...slot, ...(branchId ? { branchId } : {}), ...(initial?.consoleType ? { consoleType: initial.consoleType } : {}) });
      const r = await fetch(`/api/v1/public/availability?${q}`, { headers: { accept: 'application/json' } });
      const b = (await r.json()) as { ok: boolean; data?: { available: Array<{ id: string; name: string }> } };
      const list = b.ok ? (b.data?.available ?? []) : [];
      const hit = game ? list.find((s) => s.name.trim().toLowerCase() === game.trim().toLowerCase()) : list[0];
      if (hit) return void navigate(`/checkout?${new URLSearchParams({ stationId: hit.id, ...slot })}`);
    } catch {
      /* fall back to the /book page, which shows why (closed, none free, error) */
    } finally {
      setFinding(false);
    }
    void navigate(`/book?${p}`);
  };

  return (
    <form action="/book" method="get" onSubmit={submit} className="bk" aria-label={t('book_title')}>
      {/* Values for the no-JavaScript GET submit */}
      <input type="hidden" name="game" value={game} />
      <input type="hidden" name="date" value={date} />
      <input type="hidden" name="durationMinutes" value={duration} />
      <input type="hidden" name="players" value={players} />
      {branchId && <input type="hidden" name="branchId" value={branchId} />}

      <fieldset className="bk-step">
        <legend className="bk-step-title"><span>1</span>{t('book_pick_game')}</legend>
        <div className="bk-games" role="radiogroup" aria-label={t('book_pick_game')}>
          {['', ...games].map((g) => {
            const key = g ? themeKey(g) : null;
            const on = game === g;
            return (
              <button key={g || 'any'} type="button" role="radio" aria-checked={on} className={`bk-game${on ? ' is-on' : ''}`} onClick={() => setGame(g)}>
                {key ? (
                  on ? <video src={themeVideoUrl(key)} poster={themePosterUrl(key)} autoPlay muted loop playsInline aria-hidden="true" /> : <img src={themePosterUrl(key)} alt="" loading="lazy" />
                ) : (
                  <span aria-hidden className="bk-game-any">🎮</span>
                )}
                <span className="bk-game-name">{g || t('book_any_game')}</span>
                {on && <span aria-hidden className="bk-game-check">✓</span>}
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="bk-step bk-step-when">
        <legend className="bk-step-title"><span>2</span>{t('book_when')}</legend>
        <div className="bk-dates-wrap">
        <button type="button" className="bk-arrow" aria-label="Earlier dates" onClick={() => scrollDates(-1)}>‹</button>
        <div ref={strip} className="bk-dates" role="radiogroup" aria-label={t('book_date')}>
          {dates.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={date === d} className={`bk-date${date === d ? ' is-on' : ''}`} onClick={() => setDate(d)}>
              <span className="bk-date-day">{day(d)}</span>
              <span className="bk-date-num">{dayNum(d)}</span>
            </button>
          ))}
        </div>
        <button type="button" className="bk-arrow" aria-label="Later dates" onClick={() => scrollDates(1)}>›</button>
        </div>

        <SlotTimeline date={date} game={game} players={players} {...(branchId ? { branchId } : {})} start={startValue} duration={duration} onPick={setStart} />

        <div className="bk-row">
          <div className="bk-field">
            <label className="bk-label" htmlFor="bk-time">{t('book_time')}</label>
            <select id="bk-time" name="startMinute" className="bk-select" value={startValue} onChange={(e) => setStart(Number(e.target.value))} disabled={!options.length}>
              {options.length ? options.map((m) => <option key={m} value={m}>{minuteLabel(m)}</option>) : <option value={-1}>{t('closed')}</option>}
            </select>
          </div>
          <div className="bk-field">
            <span className="bk-label" id="bk-dur-l">{t('book_duration')}</span>
            <div className="bk-chips" role="radiogroup" aria-labelledby="bk-dur-l">
              {durations.slice(0, 5).map((m) => (
                <button key={m} type="button" role="radio" aria-checked={duration === m} className={`bk-chip${duration === m ? ' is-on' : ''}`} onClick={() => setDuration(m)}>{durationLabel(m, t.locale)}</button>
              ))}
            </div>
          </div>
          <div className="bk-field">
            <span className="bk-label" id="bk-pl-l">{t('book_players')}</span>
            <div className="bk-chips" role="radiogroup" aria-labelledby="bk-pl-l">
              {PLAYERS.map((n) => (
                <button key={n} type="button" role="radio" aria-checked={players === n} className={`bk-chip bk-chip-round${players === n ? ' is-on' : ''}`} onClick={() => setPlayers(n)}>{n}</button>
              ))}
            </div>
          </div>
        </div>
      </fieldset>

      <div className="bk-submit">
        <button type="submit" disabled={startValue < 0 || finding}>{finding ? t('bk_finding') : <>▶ {t('book_find')}</>}</button>
        {!options.length && <p className="bk-closed">{t('book_closed')}</p>}
      </div>
    </form>
  );
}

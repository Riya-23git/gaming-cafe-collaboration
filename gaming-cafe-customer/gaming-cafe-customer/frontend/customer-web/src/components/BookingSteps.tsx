import { useMemo, useRef, useState, type FormEvent } from 'react';
import { navigate } from 'vike/client/router';
import { addDaysIso } from '@gcs/shared';
import { fmtDate } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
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
  // No game picker on this page: the game comes from the link that opened it (/book?game=…), else any game.
  const [game] = useState(initial?.game && games.includes(initial.game) ? initial.game : '');
  // Duration starts as the link's (/book?durationMinutes=…) or the shortest allowed (1 hr); "Many slots" grows it seat by seat.
  const [duration, setDuration] = useState(initial?.durationMinutes && durations.includes(initial.durationMinutes) ? initial.durationMinutes : (durations.find((d) => d >= 60) ?? durations[0] ?? 60));
  const [date, setDate] = useState(() =>
    initial?.date && dates.includes(initial.date) ? initial.date : (dates.find((d) => startOptions(branches, branchId || undefined, d, today, nowMinute, duration, step).length > 0) ?? today),
  );
  const [players, setPlayers] = useState(Math.min(4, Math.max(1, initial?.players ?? 1)));
  const options = startOptions(branches, branchId || undefined, date, today, nowMinute, duration, step);
  const [start, setStart] = useState<number>(initial?.startMinute ?? -1);
  // Nothing is pre-selected: the customer's first tap picks the hour (a time from the link counts as picked).
  const [picked, setPicked] = useState(initial?.startMinute != null && initial.startMinute >= 0);
  const startValue = picked && options.includes(start) ? start : -1;
  const one = durations.find((d) => d >= 60) ?? durations[0] ?? 60;
  const fits = (s: number, len: number) => len <= rules.maxBookingMinutes && startOptions(branches, branchId || undefined, date, today, nowMinute, len, step).includes(s);
  /**
   * Seat tap. First tap = that hour. Then a seat next to the selection adds an hour, its first/last seat removes one,
   * tapping the only selected seat clears it, any other seat picks that hour instead.
   */
  const pick = (m: number) => {
    const end = startValue + duration;
    if (startValue >= 0) {
      if (m === end && fits(startValue, duration + one)) return setDuration(duration + one);
      if (m === startValue - one && fits(m, duration + one)) { setStart(m); return setDuration(duration + one); }
      if (duration > one && m === end - one) return setDuration(duration - one);
      if (duration > one && m === startValue) { setStart(m + one); return setDuration(duration - one); }
      if (m === startValue) { setPicked(false); return setDuration(one); }
    }
    setStart(m);
    setDuration(one);
    setPicked(true);
  };
  const pickDate = (d: string) => { setDate(d); setDuration(one); setPicked(false); };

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

      <fieldset className="bk-step bk-step-when">
        <legend className="bk-step-title"><span>1</span>{t('book_when')}</legend>
        <div className="bk-dates-wrap">
        <button type="button" className="bk-arrow" aria-label="Earlier dates" onClick={() => scrollDates(-1)}>‹</button>
        <div ref={strip} className="bk-dates" role="radiogroup" aria-label={t('book_date')}>
          {dates.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={date === d} className={`bk-date${date === d ? ' is-on' : ''}`} onClick={() => pickDate(d)}>
              <span className="bk-date-day">{day(d)}</span>
              <span className="bk-date-num">{dayNum(d)}</span>
            </button>
          ))}
        </div>
        <button type="button" className="bk-arrow" aria-label="Later dates" onClick={() => scrollDates(1)}>›</button>
        </div>

        <SlotTimeline date={date} game={game} players={players} {...(branchId ? { branchId } : {})} start={startValue} duration={duration} onPick={pick} />

        {/* Start time comes from clicking a seat; duration is the cafe's minimum (1 hr). Kept for the plain-form submit. */}
        <input type="hidden" name="startMinute" value={startValue} />
        <div className="bk-row bk-row-players">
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
        {startValue < 0 && options.length > 0 && <p className="bk-closed">Tap a green seat to pick your time.</p>}
        {!options.length && <p className="bk-closed">{t('book_closed')}</p>}
      </div>
    </form>
  );
}

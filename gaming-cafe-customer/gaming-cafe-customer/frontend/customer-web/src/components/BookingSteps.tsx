import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { navigate } from 'vike/client/router';
import { addDaysIso } from '@gcs/shared';
import { consoleLabel, durationLabel, fmtDate, inr, minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { Branch, Station } from '../lib/types.js';
import { type BookingRules, type QuickBookValues } from './QuickBook.js';
import { SlotTimeline } from './SlotTimeline.js';
import { setupFreeFor, useDaySchedule, type ScheduleStation } from './useDaySchedule.js';

/** Bookings are for 1 to 4 players. */
const PLAYERS = [1, 2, 3, 4];
const DEFAULT_IMG = '/images/default-station.webp';

/** Free setups offered when the chosen one is booked at the picked time (only ones free for the whole window). */
interface Suggestion { from: number; to: number; options: Array<{ id: string; name: string }> }

export function slotTakenText(options: Array<{ name: string }>): string {
  if (!options.length) return 'This time slot is already booked. No other setups are available for the selected time. Please choose another time.';
  const names = options.map((o) => o.name);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]!}`;
  return `This time slot is already booked. Please select another setup (${list}).`;
}

/**
 * Booking, setup first (like picking a screen at a multiplex): 1 setup → 2 date → 3 that setup's own slots →
 * 4 time, duration and players with the price → 5 review and confirm (checkout). Each setup has independent slots:
 * booking one never blocks another. Availability always comes from the API and stays live (useDaySchedule); the
 * server re-checks when the booking is made, so a slot taken meanwhile is refused there with the same suggestions.
 */
/** Setup type names (same as the admin's Setup management). */
const SETUP_TYPE: Record<string, string> = { PS4: 'PS4 Gaming', PS5: 'PS5 Gaming', PS5_PRO: 'PS5 Pro Gaming', PC: 'PC Gaming', VR: 'VR Gaming', RACING_SIM: 'Racing Simulator' };

export function BookingSteps({ branches, rules, stations, today, nowMinute: _nowMinute, initial }: {
  branches: Branch[];
  rules: BookingRules;
  stations: Station[];
  today: string;
  nowMinute: number;
  initial?: Partial<QuickBookValues> & { stationId?: string };
}) {
  const t = useT();
  const step = Math.max(15, rules.slotIncrementMinutes);
  const one = Math.max(step, rules.minBookingMinutes, 60);
  const durations = useMemo(() => {
    const out: number[] = [];
    for (let d = Math.max(step, rules.minBookingMinutes); d <= Math.min(rules.maxBookingMinutes, 480); d += step) if (d % 60 === 0) out.push(d);
    return out.length ? out : [one];
  }, [rules, step, one]);
  const lastDate = addDaysIso(today, rules.maxAdvanceDays);
  const dates = useMemo(() => Array.from({ length: Math.min(rules.maxAdvanceDays, 13) + 1 }, (_, i) => addDaysIso(today, i)), [today, rules.maxAdvanceDays]);
  const branchId = initial?.branchId ?? (branches.length === 1 ? branches[0]!.id : '');

  // Active setups created in the admin (Station setup). A link from a game card (/book?game=…) preselects its setup.
  const setups = useMemo(() => stations.filter((s) => !branchId || s.branchId === branchId), [stations, branchId]);
  const fromLink = initial?.stationId ?? (initial?.game ? setups.find((s) => s.name.trim().toLowerCase() === initial.game!.trim().toLowerCase())?.id : undefined);
  const [stationId, setStationId] = useState<string>(fromLink && setups.some((s) => s.id === fromLink) ? fromLink : '');
  const [date, setDate] = useState(initial?.date && initial.date >= today && initial.date <= lastDate ? initial.date : today);
  const [players, setPlayers] = useState(Math.min(4, Math.max(1, initial?.players ?? 1)));
  const [start, setStart] = useState<number>(initial?.startMinute ?? -1);
  const [duration, setDuration] = useState(initial?.durationMinutes && durations.includes(initial.durationMinutes) ? initial.durationMinutes : one);
  const [suggest, setSuggest] = useState<Suggestion | null>(null);

  const sched = useDaySchedule(date, branchId || undefined);
  const now = sched.data?.nowMinute ?? 0;
  const live = (id: string) => sched.data?.stations.find((s) => s.id === id);
  const chosen = setups.find((s) => s.id === stationId);
  const chosenLive = live(stationId);
  const fits = (s: ScheduleStation | undefined, from: number, len: number) => Boolean(s && len <= rules.maxBookingMinutes && setupFreeFor(s, from, from + len, now));
  // The picked window must still be free on this setup (the schedule refreshes live; a booking elsewhere clears it).
  const startValue = start >= 0 && fits(chosenLive, start, duration) ? start : -1;

  /** Other setups free for the whole window [from, from+len), fitting the players (never the booked ones). */
  const alternativesFor = (from: number, len: number) =>
    setups
      .filter((s) => s.id !== stationId && s.maxPlayers >= players)
      .filter((s) => fits(live(s.id), from, len))
      .map((s) => ({ id: s.id, name: s.name }));

  const pick = (m: number) => {
    setSuggest(null);
    const end = startValue + duration;
    if (startValue >= 0) {
      if (m === end && fits(chosenLive, startValue, duration + one)) return setDuration(duration + one);
      if (m === startValue - one && fits(chosenLive, m, duration + one)) { setStart(m); return setDuration(duration + one); }
      if (duration > one && m === end - one) return setDuration(duration - one);
      if (duration > one && m === startValue) { setStart(m + one); return setDuration(duration - one); }
      if (m === startValue) { setStart(-1); return setDuration(one); }
    }
    setStart(m);
    setDuration(fits(chosenLive, m, duration) ? duration : one);
  };
  /** A booked seat: say so and offer only the setups that are free for that time. */
  const tapBooked = (m: number) => {
    const len = startValue === m ? duration : one;
    setSuggest({ from: m, to: m + len, options: alternativesFor(m, len) });
  };
  const chooseSetup = (id: string, keepWindow?: { from: number; len: number }) => {
    setStationId(id);
    setSuggest(null);
    const s = setups.find((x) => x.id === id);
    if (s && players > s.maxPlayers) setPlayers(s.maxPlayers);
    if (keepWindow) { setStart(keepWindow.from); setDuration(keepWindow.len); }
  };
  /** Every start time (admin's slot increment, e.g. 4:30) where the chosen length still fits this setup. */
  const startTimes = useMemo(() => {
    const out: number[] = [];
    if (!chosenLive) return out;
    for (let m = 0; m < 1440; m += step) if (fits(chosenLive, m, duration)) out.push(m);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fits reads chosenLive / now / rules
  }, [chosenLive, duration, step, now, rules.maxBookingMinutes]);
  const pickDate = (d: string) => { setDate(d); setStart(-1); setDuration(one); setSuggest(null); };

  // Price from the existing pricing engine (station rate, peak / weekend / holiday rules), for the exact window.
  // The same call is a live re-check: if the setup is no longer free, the free alternatives are offered instead.
  const [price, setPrice] = useState<{ key: string; total: string } | null>(null);
  const priceKey = `${stationId}|${date}|${startValue}|${duration}|${players}`;
  useEffect(() => {
    if (!chosen || startValue < 0) return;
    let off = false;
    const q = new URLSearchParams({ date, startMinute: String(startValue), durationMinutes: String(duration), players: String(players), branchId: chosen.branchId });
    fetch(`/api/v1/public/availability?${q}`, { headers: { accept: 'application/json' }, cache: 'no-store' })
      .then((r) => r.json() as Promise<{ ok: boolean; data?: { available: Array<{ id: string; name: string; quote: { subtotal: string } }> } }>)
      .then((b) => {
        if (off || !b.ok) return;
        const list = b.data?.available ?? [];
        const hit = list.find((s) => s.id === chosen.id);
        if (hit) setPrice({ key: priceKey, total: hit.quote.subtotal });
        else {
          setSuggest({ from: startValue, to: startValue + duration, options: list.filter((s) => s.id !== chosen.id && setups.some((x) => x.id === s.id)).map((s) => ({ id: s.id, name: s.name })) });
          sched.reload();
        }
      })
      .catch(() => undefined);
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- priceKey covers every input
  }, [priceKey]);
  const total = price && price.key === priceKey ? price.total : null;

  const strip = useRef<HTMLDivElement>(null);
  const scrollDates = (dir: number) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.8, behavior: 'smooth' });
  const day = (d: string) => (d === today ? t('today') : d === addDaysIso(today, 1) ? t('tomorrow') : fmtDate(`${d}T12:00:00Z`, 'UTC', { weekday: 'short' }, t.locale));
  const dayNum = (d: string) => fmtDate(`${d}T12:00:00Z`, 'UTC', { day: 'numeric', month: 'short' }, t.locale);

  /** Free 1-hour slots left on `date` for a setup (its card's availability badge). */
  const freeHours = (id: string) => {
    const s = live(id);
    if (!s) return null;
    if (!s.operational) return -1;
    let n = 0;
    for (const h of s.hours) for (let m = Math.ceil(h.open / 60) * 60; m + 60 <= h.close; m += 60) if (setupFreeFor(s, m, m + 60, now)) n++;
    return n;
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!chosen || startValue < 0) return;
    void navigate(`/checkout?${new URLSearchParams({ stationId: chosen.id, date, startMinute: String(startValue), durationMinutes: String(duration), players: String(players) })}`);
  };

  return (
    <form action="/book" method="get" onSubmit={submit} className="bk bk-setupflow" aria-label={t('book_title')}>
      <input type="hidden" name="setup" value={stationId} />
      <input type="hidden" name="date" value={date} />

      {/* 1. Setup */}
      <fieldset className="bk-step bk-step-setup">
        <legend className="bk-step-title"><span>1</span>Select setup</legend>
        {setups.length ? (
          <div className="bk-setups" role="radiogroup" aria-label="Setup">
            {setups.map((s, i) => {
              const free = freeHours(s.id);
              const on = s.id === stationId;
              const badge = free === null ? '…' : free < 0 ? 'Not available' : free === 0 ? 'Fully booked' : `${free} ${free === 1 ? 'slot' : 'slots'} free`;
              return (
                <button key={s.id} type="button" role="radio" aria-checked={on} className={`bk-setup${on ? ' is-on' : ''}`} onClick={() => chooseSetup(s.id)}>
                  <img className="bk-setup-img" src={s.images?.[0] || DEFAULT_IMG} alt="" loading="lazy" />
                  <span className="bk-setup-body">
                    <span className="bk-setup-name">{s.name}{!/setup/i.test(s.name) && <small className="bk-setup-no">Setup {i + 1}</small>}</span>
                    <span className="bk-setup-type">{SETUP_TYPE[s.consoleType] ?? consoleLabel(s.consoleType)} · up to {s.maxPlayers} {s.maxPlayers === 1 ? 'player' : 'players'}</span>
                    {s.description && <span className="bk-setup-desc">{s.description}</span>}
                    <span className="bk-setup-foot">
                      <span className="bk-setup-price">{inr(s.basePricePerHour)}<small>/hour</small></span>
                      <span className={`bk-setup-badge ${free === null ? '' : free > 0 ? 'is-free' : 'is-full'}`}>{badge}</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="bk-closed">No setups are taking bookings right now.</p>
        )}
      </fieldset>

      {/* 2. Date */}
      <fieldset className="bk-step bk-step-when">
        <legend className="bk-step-title"><span>2</span>Select date</legend>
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
        <label className="bk-cal">
          <span>Or pick from calendar</span>
          <input type="date" value={date} min={today} max={lastDate} onChange={(ev) => { const v = ev.target.value; if (v && v >= today && v <= lastDate) pickDate(v); }} />
        </label>
      </fieldset>

      {/* 3. That setup's slots */}
      <fieldset className="bk-step bk-step-slots">
        <legend className="bk-step-title"><span>3</span>{chosen ? `${chosen.name} · slots on ${dayNum(date)}` : 'Check slots'}</legend>
        {chosen ? (
          <SlotTimeline data={sched.data} error={sched.error} stationId={chosen.id} start={startValue} duration={duration} onPick={pick} onBooked={tapBooked} />
        ) : (
          <p className="bk-hint">Select a setup above to see its free and booked slots.</p>
        )}
        {suggest && (
          <div className="bk-suggest" role="alert">
            <p>{slotTakenText(suggest.options)}</p>
            {suggest.options.length > 0 && (
              <div className="bk-suggest-list">
                {suggest.options.map((o) => (
                  <button key={o.id} type="button" onClick={() => chooseSetup(o.id, { from: suggest.from, len: suggest.to - suggest.from })}>
                    {o.name} · {minuteLabel(suggest.from)} – {minuteLabel(suggest.to)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </fieldset>

      {/* 4. Time, duration, players, price */}
      <fieldset className="bk-step bk-step-details" disabled={!chosen}>
        <legend className="bk-step-title"><span>4</span>Time &amp; duration</legend>
        <div className="bk-row bk-row-details">
          <div className="bk-field">
            <label className="bk-label" htmlFor="bk-st">Start time</label>
            <select id="bk-st" className="bk-select" value={startValue >= 0 ? String(startValue) : ''} onChange={(ev) => { setSuggest(null); setStart(ev.target.value === '' ? -1 : Number(ev.target.value)); }}>
              <option value="">{startTimes.length ? 'Choose a start time' : 'No free start times'}</option>
              {startTimes.map((m) => <option key={m} value={m}>{minuteLabel(m)}</option>)}
            </select>
          </div>
          <div className="bk-field">
            <span className="bk-label" id="bk-du-l">Duration</span>
            <div className="bk-chips" role="radiogroup" aria-labelledby="bk-du-l">
              {durations.map((d) => {
                const ok = startValue < 0 || fits(chosenLive, startValue, d);
                return (
                  <button key={d} type="button" role="radio" aria-checked={duration === d} disabled={!ok} title={ok ? undefined : 'Overlaps a booked slot'} className={`bk-chip${duration === d ? ' is-on' : ''}`} onClick={() => { setDuration(d); setSuggest(null); }}>
                    {durationLabel(d, t.locale)}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="bk-field">
            <span className="bk-label" id="bk-pl-l">{t('book_players')}</span>
            <div className="bk-chips" role="radiogroup" aria-labelledby="bk-pl-l">
              {PLAYERS.map((n) => {
                const ok = !chosen || n <= chosen.maxPlayers;
                return <button key={n} type="button" role="radio" aria-checked={players === n} disabled={!ok} className={`bk-chip bk-chip-round${players === n ? ' is-on' : ''}`} onClick={() => setPlayers(n)}>{n}</button>;
              })}
            </div>
          </div>
        </div>
        {chosen && startValue >= 0 && (
          <dl className="bk-summary">
            <div><dt>Setup</dt><dd>{chosen.name}</dd></div>
            <div><dt>Date</dt><dd>{day(date)}, {dayNum(date)}</dd></div>
            <div><dt>Time</dt><dd>{minuteLabel(startValue)} – {minuteLabel(startValue + duration)}</dd></div>
            <div><dt>Total</dt><dd className="bk-summary-total">{total ? inr(total) : '…'}</dd></div>
          </dl>
        )}
      </fieldset>

      {/* 5. Confirm (review page re-checks and saves) */}
      <div className="bk-submit">
        <button type="submit" disabled={!chosen || startValue < 0}>▶ Continue to confirm</button>
        {!chosen && <p className="bk-closed">Select a setup to start.</p>}
        {chosen && startValue < 0 && <p className="bk-closed">Tap a green seat to pick your time.</p>}
      </div>
    </form>
  );
}

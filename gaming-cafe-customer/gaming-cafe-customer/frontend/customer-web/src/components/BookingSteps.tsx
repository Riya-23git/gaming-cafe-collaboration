import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { navigate } from 'vike/client/router';
import { addDaysIso, setupSlotMinutes } from '@gcs/shared';
import { durationLabel, fmtDate, inr, minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { Branch, Station } from '../lib/types.js';
import { type BookingRules, type QuickBookValues } from './QuickBook.js';
import { SlotTimeline } from './SlotTimeline.js';
import { setupFreeFor, useDaySchedule, type ScheduleStation } from './useDaySchedule.js';
import { SetupTags } from './cards.js';
import { useHourFrom, usePlayerSizes } from '../lib/price-list.js';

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
/** One selected session: minutes from local midnight. */
interface Win { start: number; duration: number }
const sortWins = (ws: Win[]) => [...ws].sort((a, b) => a.start - b.start);
/** Joins sessions that touch or overlap (2–3 PM + 3–4 PM → 2–4 PM). */
function mergeWins(ws: Win[]): Win[] {
  const out: Win[] = [];
  for (const w of sortWins(ws)) {
    const last = out[out.length - 1];
    if (last && last.start + last.duration >= w.start) last.duration = Math.max(last.duration, w.start + w.duration - last.start);
    else out.push({ ...w });
  }
  return out;
}
/** Seat tap (seats of `cell` minutes): a selected seat comes out of its session (splitting it); a free seat is added and joined. */
function toggleSeat(ws: Win[], m: number, cell: number): Win[] {
  const hit = ws.find((w) => w.start < m + cell && w.start + w.duration > m);
  if (!hit) return ws.length >= 6 ? ws : mergeWins([...ws, { start: m, duration: cell }]);
  const end = hit.start + hit.duration;
  const parts = [{ start: hit.start, duration: m - hit.start }, { start: m + cell, duration: end - (m + cell) }].filter((p) => p.duration >= cell);
  return sortWins([...ws.filter((w) => w !== hit), ...parts]);
}

/** Setup type names (same as the admin's Setup management). */

const PHONE_QUERY = '(max-width: 639px)';
/** True on phone widths. Server render and hydration assume desktop, then it updates. */
function usePhone(): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(PHONE_QUERY); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

export function BookingSteps({ branches, rules, stations, today, nowMinute: _nowMinute, initial }: {
  branches: Branch[];
  rules: BookingRules;
  stations: Station[];
  today: string;
  nowMinute: number;
  initial?: Partial<QuickBookValues> & { stationId?: string };
}) {
  const hour = useHourFrom();
  // Player buttons: the group sizes on the price list (admin → Pricing).
  const sizes = usePlayerSizes();
  const t = useT();
  const step = Math.max(15, rules.slotIncrementMinutes);
  const one = Math.max(step, rules.minBookingMinutes, 60);
  /** Longest single session the customer can pick: 4 hours. */
  const maxLen = Math.min(rules.maxBookingMinutes, 240);
  // 30-minute play is offered when Café settings allow it (increment and minimum of 30 minutes or less).
  const canHalf = step <= 30 && rules.minBookingMinutes <= 30;
  const durations = useMemo(() => {
    const out: number[] = [];
    for (let d = Math.max(step, rules.minBookingMinutes); d <= maxLen; d += step) if (d % 60 === 0) out.push(d);
    return out.length ? out : [one];
  }, [rules, step, one, maxLen]);
  const lastDate = addDaysIso(today, rules.maxAdvanceDays);
  const dates = useMemo(() => Array.from({ length: rules.maxAdvanceDays + 1 }, (_, i) => addDaysIso(today, i)), [today, rules.maxAdvanceDays]);
  const branchId = initial?.branchId ?? (branches.length === 1 ? branches[0]!.id : '');

  // Active setups created in the admin (Station setup). A link from a game card (/book?game=…) preselects its setup.
  const setups = useMemo(() => stations.filter((s) => !branchId || s.branchId === branchId), [stations, branchId]);
  const fromLink = initial?.stationId ?? (initial?.game ? setups.find((s) => s.name.trim().toLowerCase() === initial.game!.trim().toLowerCase())?.id : undefined);
  const [stationId, setStationId] = useState<string>(fromLink && setups.some((s) => s.id === fromLink) ? fromLink : '');
  const [date, setDate] = useState(initial?.date && initial.date >= today && initial.date <= lastDate ? initial.date : today);
  const [players, setPlayers] = useState(() => (sizes.includes(initial?.players ?? 1) ? (initial?.players ?? 1) : (sizes[0] ?? 1)));
  // Selected sessions on the chosen setup: one or more separate times for this customer (e.g. 2–4 PM and 6–7 PM).
  const [wins, setWins] = useState<Win[]>(() => (initial?.startMinute !== undefined && initial.startMinute >= 0 ? [{ start: initial.startMinute, duration: initial.durationMinutes && durations.includes(initial.durationMinutes) ? initial.durationMinutes : one }] : []));
  const [suggest, setSuggest] = useState<Suggestion | null>(null);

  const sched = useDaySchedule(date, branchId || undefined);
  const now = sched.data?.nowMinute ?? 0;
  const live = (id: string) => sched.data?.stations.find((s) => s.id === id);
  const chosen = setups.find((s) => s.id === stationId);
  /** Seat size comes from the setup (admin → Setup management → Slot length): 30-minute or 1-hour slots. */
  /** Default time length for a setup (admin → Setup management → Slot length); the customer can switch it. */
  const slotOf = (s: Station | undefined): 30 | 60 => (canHalf ? setupSlotMinutes(s) : 60);
  // Time length picked after the date: 30 minutes or 1 hour. It sets how the slots are split, on every setup.
  const [len, setLen] = useState<30 | 60>(() => slotOf(setups.find((s) => s.id === stationId)));
  const cell: 30 | 60 = canHalf ? len : 60;
  const chosenLive = live(stationId);
  const fits = (s: ScheduleStation | undefined, from: number, len: number) => Boolean(s && len <= maxLen && setupFreeFor(s, from, from + len, now));
  // Sessions still free on this setup (the schedule refreshes live; one taken meanwhile drops out and is reported).
  const liveWins = wins.filter((w) => fits(chosenLive, w.start, w.duration));
  const lostWins = chosenLive ? wins.filter((w) => !fits(chosenLive, w.start, w.duration)) : [];

  /** Other setups free for the whole window [from, from+len), fitting the players (never the booked ones). */
  const alternativesFor = (from: number, len: number) =>
    setups
      .filter((s) => s.id !== stationId)
      .filter((s) => fits(live(s.id), from, len))
      .map((s) => ({ id: s.id, name: s.name }));

  /** Tap a seat: a free hour is added (joined to a session next to it); a selected hour is taken out again. */
  const [tooLong, setTooLong] = useState(false);
  const pick = (m: number) => {
    setSuggest(null);
    const next = toggleSeat(liveWins, m, cell);
    // Joining seats can't make one session longer than 4 hours.
    if (next.some((w) => w.duration > maxLen)) { setTooLong(true); return; }
    setTooLong(false);
    setWins(next);
  };
  /** A booked seat: say so and offer only the setups that are free for that time. */
  const tapBooked = (m: number) => setSuggest({ from: m, to: m + cell, options: alternativesFor(m, cell) });
  const chooseSetup = (id: string, keepWindow?: { from: number; len: number }) => {
    setSuggest(null);
    setTooLong(false);
    if (keepWindow) {
      const c = cell;
      const from = Math.floor(keepWindow.from / c) * c;
      setStationId(id);
      setLen(c);
      setWins([{ start: from, duration: Math.max(c, Math.ceil((keepWindow.from + keepWindow.len - from) / c) * c) }]);
      return;
    }
    // Accordion: the open setup closes when tapped again; opening another closes this one.
    setWins([]);
    setLen(slotOf(setups.find((x) => x.id === id)));
    setStationId(id === stationId ? '' : id);
  };
  const chooseLen = (l: 30 | 60) => { if (l === cell) return; setLen(l); setWins([]); setSuggest(null); setTooLong(false); };
  const pickDate = (d: string) => { setDate(d); setWins([]); setSuggest(null); };

  // Price from the existing pricing engine (station rate, peak / weekend / holiday rules), for every session.
  // The same calls are a live re-check: a session that is no longer free offers the setups free at that time.
  const [price, setPrice] = useState<{ key: string; total: string; each: string[] } | null>(null);
  const priceKey = `${stationId}|${date}|${liveWins.map((w) => `${w.start}+${w.duration}`).join(',')}|${players}`;
  useEffect(() => {
    if (!chosen || !liveWins.length) return;
    let off = false;
    type Avail = { ok: boolean; data?: { available: Array<{ id: string; name: string; quote: { subtotal: string } }> } };
    void Promise.all(liveWins.map((w) => {
      const q = new URLSearchParams({ date, startMinute: String(w.start), durationMinutes: String(w.duration), players: String(players), branchId: chosen.branchId });
      return fetch(`/api/v1/public/availability?${q}`, { headers: { accept: 'application/json' }, cache: 'no-store' }).then((r) => r.json() as Promise<Avail>);
    })).then((all) => {
      if (off) return;
      const each: string[] = [];
      for (const [i, b] of all.entries()) {
        const list = b.data?.available ?? [];
        const hit = list.find((x) => x.id === chosen.id);
        if (!hit) {
          const w = liveWins[i]!;
          setSuggest({ from: w.start, to: w.start + w.duration, options: list.filter((x) => x.id !== chosen.id && setups.some((y) => y.id === x.id)).map((x) => ({ id: x.id, name: x.name })) });
          sched.reload();
          return;
        }
        each.push(hit.quote.subtotal);
      }
      setPrice({ key: priceKey, total: each.reduce((n, v) => n + Number(v), 0).toFixed(2), each });
    }).catch(() => undefined);
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- priceKey covers every input
  }, [priceKey]);
  const total = price && price.key === priceKey ? price.total : null;
  const totalMinutes = liveWins.reduce((n, w) => n + w.duration, 0);

  const strip = useRef<HTMLDivElement>(null);
  const lastSetup = useRef(stationId);
  useEffect(() => {
    if (lastSetup.current === stationId) return;
    lastSetup.current = stationId;
    if (!stationId) return;
    const t = window.setTimeout(() => {
      const el = document.querySelector('.bk-setup.is-on');
      if (el && el.getBoundingClientRect().top < 80) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => window.clearTimeout(t);
  }, [stationId]);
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
    const [first, ...rest] = liveWins;
    if (!chosen || !first) return;
    const q = new URLSearchParams({ stationId: chosen.id, date, startMinute: String(first.start), durationMinutes: String(first.duration), players: String(players) });
    if (rest.length) q.set('slots', rest.map((w) => `${w.start}-${w.duration}`).join(','));
    void navigate(`/checkout?${q}`);
  };

  const phone = usePhone();
  const dateStep = (
      <fieldset id="bk-date" className="bk-step bk-step-when">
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
      </fieldset>
  );
  const lenStep = (
      <fieldset className="bk-step bk-step-when bk-step-len">
        <legend className="bk-step-title"><span>3</span>Select time</legend>
        <div className="bk-lens" role="radiogroup" aria-label="Time length">
          {([30, 60] as const).filter((l) => l === 60 || canHalf).map((l) => (
            <button key={l} type="button" role="radio" aria-checked={cell === l} className={`bk-len${cell === l ? ' is-on' : ''}`} onClick={() => chooseLen(l)}>
              <strong>{l === 30 ? '30' : '1'}</strong>
              <span>{l === 30 ? 'minutes' : 'hour'}</span>
            </button>
          ))}
        </div>
      </fieldset>
  );
  const slotsStep = (
      <fieldset className="bk-step bk-step-slots">
        <legend className="bk-step-title"><span>4</span>{chosen ? `${cell === 30 ? '30-minute' : '1-hour'} slots on ${dayNum(date)}` : 'Check slots'}</legend>
        {lostWins.length > 0 && <p className="bk-suggest" role="alert">{lostWins.map((w) => `${minuteLabel(w.start)} – ${minuteLabel(w.start + w.duration)}`).join(', ')} {lostWins.length === 1 ? 'was' : 'were'} just booked by someone else and removed from your selection.</p>}
        {chosen ? (
          <SlotTimeline data={sched.data} error={sched.error} stationId={chosen.id} start={-1} duration={0} windows={liveWins} onPick={pick} onBooked={tapBooked} compact={phone} cell={cell} />
        ) : (
          <p className="bk-hint">Select a setup above to see its free and booked slots.</p>
        )}
        {tooLong && <p className="bk-suggest" role="alert">One session can be up to 4 hours. Tap a separate time to add another session.</p>}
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
  );

  const playersStep = (
      <fieldset className="bk-step bk-step-details">
        <legend className="bk-step-title"><span>5</span>Players</legend>
        <div className="bk-players">
          <div className="bk-chips" role="radiogroup" aria-label={t('book_players')}>
            {sizes.map((n) => <button key={n} type="button" role="radio" aria-checked={players === n} className={`bk-chip bk-chip-round${players === n ? ' is-on' : ''}`} onClick={() => setPlayers(n)}>{n}</button>)}
          </div>
        </div>
        {chosen && liveWins.length > 0 && (
          <dl className="bk-summary">
            <div><dt>Setup</dt><dd>{chosen.name}</dd></div>
            <div><dt>Date</dt><dd>{day(date)}, {dayNum(date)}</dd></div>
            <div><dt>Players</dt><dd>{players} {players === 1 ? 'person' : 'persons'}</dd></div>
            <div><dt>{liveWins.length > 1 ? `Time · ${liveWins.length} sessions` : 'Time'}</dt><dd>{liveWins.map((w) => <span key={w.start} className="block">{minuteLabel(w.start)} – {minuteLabel(w.start + w.duration)}</span>)}</dd></div>
            <div><dt>Total · {durationLabel(totalMinutes, t.locale)}</dt><dd className="bk-summary-total">{total ? inr(total) : '…'}</dd></div>
          </dl>
        )}
        <div className="bk-submit">
          <button type="submit" disabled={!liveWins.length}>▶ Continue to confirm{liveWins.length > 1 ? ` · ${liveWins.length} sessions` : ''}</button>
          {!liveWins.length && <p className="bk-closed">Tap a green seat to pick your time.</p>}
        </div>
      </fieldset>
  );

  return (
    <form action="/book" method="get" onSubmit={submit} className="bk bk-setupflow" aria-label={t('book_title')}>
      <input type="hidden" name="setup" value={stationId} />
      <input type="hidden" name="date" value={date} />

      {/* 1. Setup: an accordion. The open setup shows its date, slots and players right under it. */}
      <fieldset className="bk-step bk-step-setup">
        <legend className="bk-step-title"><span>1</span>Select setup</legend>
        {setups.length ? (
          <div className="bk-setups bk-acc">
            {setups.map((s, i) => {
              const free = freeHours(s.id);
              const on = s.id === stationId;
              const badge = free === null ? '…' : free < 0 ? 'Not available' : free === 0 ? 'Fully booked' : `${free} ${free === 1 ? 'slot' : 'slots'} free`;
              return (
                <div key={s.id} className={`bk-acc-item${on ? ' is-open' : ''}`}>
                  <button type="button" id={`bk-acc-h-${s.id}`} aria-expanded={on} aria-controls={`bk-acc-p-${s.id}`} className={`bk-setup${on ? ' is-on' : ''}`} onClick={() => chooseSetup(s.id)}>
                    <img className="bk-setup-img" src={s.images?.[0] || DEFAULT_IMG} alt="" loading="lazy" />
                    <span className="bk-setup-body">
                      <span className="bk-setup-name">{s.name}{!/setup/i.test(s.name) && <small className="bk-setup-no">Setup {i + 1}</small>}</span>
                      <SetupTags consoleType={s.consoleType} maxPlayers={s.maxPlayers} slot={canHalf ? 0 : 60} className="bk-setup-tags" />
                      {s.description && <span className="bk-setup-desc">{s.description}</span>}
                      <span className="bk-setup-foot">
                        <span className="bk-setup-price">{inr(hour)}<small>/hour</small></span>
                        <span className={`bk-setup-badge ${free === null ? '' : free > 0 ? 'is-free' : 'is-full'}`}>{badge}</span>
                      </span>
                    </span>
                    <span className="bk-acc-chev" aria-hidden>⌄</span>
                  </button>
                  {on && (
                    <div id={`bk-acc-p-${s.id}`} role="region" aria-labelledby={`bk-acc-h-${s.id}`} className="bk-inline bk-acc-panel">
                      {dateStep}{lenStep}{slotsStep}{playersStep}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="bk-closed">No setups are taking bookings right now.</p>
        )}
      </fieldset>

      {!chosen && setups.length > 0 && <p className="bk-closed bk-acc-hint">Tap a setup to see its dates, slots and players.</p>}
    </form>
  );
}

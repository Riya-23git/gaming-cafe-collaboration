import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { navigate } from 'vike/client/router';
import { addDaysIso } from '@gcs/shared';
import { durationLabel, fmtDate, inr, minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { Branch, Station } from '../lib/types.js';
import { type BookingRules, type QuickBookValues } from './QuickBook.js';
import { SlotTimeline } from './SlotTimeline.js';
import { setupFreeFor, useDaySchedule, type ScheduleStation } from './useDaySchedule.js';
import { SetupTags } from './cards.js';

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
/** Seat tap (1-hour seats): a selected hour comes out of its session (splitting it); a free hour is added and joined. */
function toggleSeat(ws: Win[], m: number, minLen: number): Win[] {
  const hit = ws.find((w) => w.start < m + 60 && w.start + w.duration > m);
  if (!hit) return ws.length >= 6 ? ws : mergeWins([...ws, { start: m, duration: 60 }]);
  const end = hit.start + hit.duration;
  const parts = [{ start: hit.start, duration: m - hit.start }, { start: m + 60, duration: end - (m + 60) }].filter((p) => p.duration > 0 && p.duration >= minLen);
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
  const t = useT();
  const step = Math.max(15, rules.slotIncrementMinutes);
  const one = Math.max(step, rules.minBookingMinutes, 60);
  /** Longest single session the customer can pick: 4 hours. */
  const maxLen = Math.min(rules.maxBookingMinutes, 240);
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
  const [players, setPlayers] = useState(Math.min(4, Math.max(1, initial?.players ?? 1)));
  // Selected sessions on the chosen setup: one or more separate times for this customer (e.g. 2–4 PM and 6–7 PM).
  const [wins, setWins] = useState<Win[]>(() => (initial?.startMinute !== undefined && initial.startMinute >= 0 ? [{ start: initial.startMinute, duration: initial.durationMinutes && durations.includes(initial.durationMinutes) ? initial.durationMinutes : one }] : []));
  const [suggest, setSuggest] = useState<Suggestion | null>(null);

  const sched = useDaySchedule(date, branchId || undefined);
  const now = sched.data?.nowMinute ?? 0;
  const live = (id: string) => sched.data?.stations.find((s) => s.id === id);
  const chosen = setups.find((s) => s.id === stationId);
  const chosenLive = live(stationId);
  const fits = (s: ScheduleStation | undefined, from: number, len: number) => Boolean(s && len <= maxLen && setupFreeFor(s, from, from + len, now));
  // Sessions still free on this setup (the schedule refreshes live; one taken meanwhile drops out and is reported).
  const liveWins = wins.filter((w) => fits(chosenLive, w.start, w.duration));
  const lostWins = chosenLive ? wins.filter((w) => !fits(chosenLive, w.start, w.duration)) : [];

  /** Other setups free for the whole window [from, from+len), fitting the players (never the booked ones). */
  const alternativesFor = (from: number, len: number) =>
    setups
      .filter((s) => s.id !== stationId && s.maxPlayers >= players)
      .filter((s) => fits(live(s.id), from, len))
      .map((s) => ({ id: s.id, name: s.name }));

  /** Tap a seat: a free hour is added (joined to a session next to it); a selected hour is taken out again. */
  const [tooLong, setTooLong] = useState(false);
  const pick = (m: number) => {
    setSuggest(null);
    const next = toggleSeat(liveWins, m, Math.min(one, 60));
    // Joining seats can't make one session longer than 4 hours.
    if (next.some((w) => w.duration > maxLen)) { setTooLong(true); return; }
    setTooLong(false);
    setWins(next);
  };
  /** A booked seat: say so and offer only the setups that are free for that time. */
  const tapBooked = (m: number) => setSuggest({ from: m, to: m + 60, options: alternativesFor(m, 60) });
  const chooseSetup = (id: string, keepWindow?: { from: number; len: number }) => {
    setStationId(id);
    setSuggest(null);
    const s = setups.find((x) => x.id === id);
    if (s && players > s.maxPlayers) setPlayers(s.maxPlayers);
    if (keepWindow) setWins([{ start: keepWindow.from, duration: keepWindow.len }]);
    else if (id !== stationId) setWins([]);
  };
  /** Session i may take length d: free on the setup and not running into the next selected session. */
  const lenOk = (i: number, d: number) => { const w = liveWins[i]!; const nx = liveWins[i + 1]; return fits(chosenLive, w.start, d) && (!nx || w.start + d <= nx.start); };
  /** Start times for session i (admin's increment, e.g. 4:30): free for its length, clear of the other sessions. */
  const startsFor = (i: number) => {
    const w = liveWins[i]!;
    const others = liveWins.filter((_, j) => j !== i);
    const out: number[] = [];
    for (let m = 0; m < 1440; m += step) if (fits(chosenLive, m, w.duration) && !others.some((o) => o.start < m + w.duration && o.start + o.duration > m)) out.push(m);
    return out;
  };
  const editWin = (i: number, next: Win) => { setSuggest(null); setWins(sortWins(liveWins.map((w, j) => (j === i ? next : w)))); };
  const removeWin = (i: number) => setWins(liveWins.filter((_, j) => j !== i));
  /** "+ Add another time": the first free hour after the last session (or the first of the day). */
  const addWin = () => {
    const from = liveWins.length ? liveWins[liveWins.length - 1]!.start + liveWins[liveWins.length - 1]!.duration + 60 : 0;
    for (let m = Math.ceil(from / 60) * 60; m + one <= 1440; m += 60) {
      if (fits(chosenLive, m, one) && !liveWins.some((o) => o.start < m + one && o.start + o.duration > m)) return setWins(sortWins([...liveWins, { start: m, duration: one }]));
    }
  };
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
    if (!window.matchMedia(PHONE_QUERY).matches) return;
    const t = window.setTimeout(() => document.querySelector('.bk-setup.is-on')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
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

  // Phone: the date and slots open right under the tapped setup card (Setup 1 → under Setup 1, and so on).
  const phone = usePhone();
  const inline = phone && Boolean(chosen);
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
  const slotsStep = (
      <fieldset className="bk-step bk-step-slots">
        <legend className="bk-step-title"><span>3</span>{chosen ? `${chosen.name} · slots on ${dayNum(date)}` : 'Check slots'}</legend>
        {lostWins.length > 0 && <p className="bk-suggest" role="alert">{lostWins.map((w) => `${minuteLabel(w.start)} – ${minuteLabel(w.start + w.duration)}`).join(', ')} {lostWins.length === 1 ? 'was' : 'were'} just booked by someone else and removed from your selection.</p>}
        {chosen ? (
          <SlotTimeline data={sched.data} error={sched.error} stationId={chosen.id} start={-1} duration={0} windows={liveWins} onPick={pick} onBooked={tapBooked} compact={phone} />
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
                <Fragment key={s.id}>
                <button type="button" role="radio" aria-checked={on} className={`bk-setup${on ? ' is-on' : ''}`} onClick={() => chooseSetup(s.id)}>
                  <img className="bk-setup-img" src={s.images?.[0] || DEFAULT_IMG} alt="" loading="lazy" />
                  <span className="bk-setup-body">
                    <span className="bk-setup-name">{s.name}{!/setup/i.test(s.name) && <small className="bk-setup-no">Setup {i + 1}</small>}</span>
                    <SetupTags consoleType={s.consoleType} maxPlayers={s.maxPlayers} className="bk-setup-tags" />
                    {s.description && <span className="bk-setup-desc">{s.description}</span>}
                    <span className="bk-setup-foot">
                      <span className="bk-setup-price">{inr(s.basePricePerHour)}<small>/hour</small></span>
                      <span className={`bk-setup-badge ${free === null ? '' : free > 0 ? 'is-free' : 'is-full'}`}>{badge}</span>
                    </span>
                  </span>
                </button>
                {on && inline && <div className="bk-inline">{dateStep}{slotsStep}</div>}
                </Fragment>
              );
            })}
          </div>
        ) : (
          <p className="bk-closed">No setups are taking bookings right now.</p>
        )}
      </fieldset>

      {/* 2. Date and 3. that setup's slots (on phone they open under the chosen setup card instead) */}
      {!inline && dateStep}
      {!inline && slotsStep}

      {/* 4. Sessions (start + duration each), players, price */}
      <fieldset className="bk-step bk-step-details" disabled={!chosen}>
        <legend className="bk-step-title"><span>4</span>Time &amp; duration</legend>
        {liveWins.length === 0 ? (
          <p className="bk-hint">Tap a green seat above to pick a time. You can pick more than one.</p>
        ) : (
          <div className="bk-sessions">
            {liveWins.map((w, i) => (
              <div key={w.start} className="bk-sess">
                {liveWins.length > 1 && <span className="bk-sess-no" aria-hidden>{i + 1}</span>}
                <div className="bk-sess-start">
                  <label className="bk-label" htmlFor={`bk-st-${i}`}>Start time</label>
                  <select id={`bk-st-${i}`} className="bk-select" value={String(w.start)} onChange={(ev) => editWin(i, { ...w, start: Number(ev.target.value) })}>
                    {startsFor(i).map((m) => <option key={m} value={m}>{minuteLabel(m)}</option>)}
                  </select>
                </div>
                <div className="bk-sess-dur">
                  <span className="bk-label" id={`bk-du-l-${i}`}>Duration</span>
                  <div className="bk-sess-chips" role="radiogroup" aria-labelledby={`bk-du-l-${i}`}>
                    {durations.map((d) => {
                      const ok = lenOk(i, d);
                      return (
                        <button key={d} type="button" role="radio" aria-checked={w.duration === d} disabled={!ok} title={ok ? undefined : 'Overlaps a booked slot or your next session'} className={`bk-chip${w.duration === d ? ' is-on' : ''}`} onClick={() => editWin(i, { ...w, duration: d })}>
                          {durationLabel(d, t.locale)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button type="button" className="bk-sess-x" onClick={() => removeWin(i)} aria-label={`Remove ${minuteLabel(w.start)} session`} title="Remove">✕</button>
              </div>
            ))}
            {liveWins.length < 6 && <button type="button" className="bk-add-link" onClick={addWin}>+ Add another time</button>}
          </div>
        )}
        <div className="bk-players">
          <span className="bk-label" id="bk-pl-l">{t('book_players')}</span>
          <div className="bk-chips" role="radiogroup" aria-labelledby="bk-pl-l">
            {PLAYERS.map((n) => {
              const ok = !chosen || n <= chosen.maxPlayers;
              return <button key={n} type="button" role="radio" aria-checked={players === n} disabled={!ok} className={`bk-chip bk-chip-round${players === n ? ' is-on' : ''}`} onClick={() => setPlayers(n)}>{n}</button>;
            })}
          </div>
        </div>
        {chosen && liveWins.length > 0 && (
          <dl className="bk-summary">
            <div><dt>Setup</dt><dd>{chosen.name}</dd></div>
            <div><dt>Date</dt><dd>{day(date)}, {dayNum(date)}</dd></div>
            <div><dt>{liveWins.length > 1 ? `Time · ${liveWins.length} sessions` : 'Time'}</dt><dd>{liveWins.map((w) => <span key={w.start} className="block">{minuteLabel(w.start)} – {minuteLabel(w.start + w.duration)}</span>)}</dd></div>
            <div><dt>Total{liveWins.length > 1 ? ` · ${durationLabel(totalMinutes, t.locale)}` : ''}</dt><dd className="bk-summary-total">{total ? inr(total) : '…'}</dd></div>
          </dl>
        )}
      </fieldset>

      {/* 5. Confirm (review page re-checks and saves) */}
      <div className="bk-submit">
        <button type="submit" disabled={!chosen || !liveWins.length}>▶ Continue to confirm{liveWins.length > 1 ? ` · ${liveWins.length} sessions` : ''}</button>
        {!chosen && <p className="bk-closed">Select a setup to start.</p>}
        {chosen && !liveWins.length && <p className="bk-closed">Tap a green seat to pick your time.</p>}
      </div>
    </form>
  );
}

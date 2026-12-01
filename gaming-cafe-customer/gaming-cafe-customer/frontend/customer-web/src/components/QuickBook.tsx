import { useMemo, useState, type FormEvent } from 'react';
import { navigate } from 'vike/client/router';
import { addDaysIso } from '@gcs/shared';
import { consoleLabel, durationLabel, fmtDate, minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { Branch, ConsoleType } from '../lib/types.js';

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export interface BookingRules { slotIncrementMinutes: number; minBookingMinutes: number; maxBookingMinutes: number; maxAdvanceDays: number }
export interface QuickBookValues { branchId?: string; game?: string; date: string; startMinute: number; durationMinutes: number; players: number; consoleType?: string }

/** Start times (30-min grid) that fit the chosen duration inside the branch's opening hours. */
/** Start times on `date` that fit `duration` inside opening hours, every `step` minutes (the cafe's booking increment). */
export function startOptions(branches: Branch[], branchId: string | undefined, date: string, today: string, nowMinute: number, duration: number, step = 30): number[] {
  const day = DAY_KEYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
  const set = new Set<number>();
  for (const b of branches.filter((x) => !branchId || x.id === branchId)) {
    for (const iv of b.openingHours?.[day] ?? []) {
      for (let m = Math.ceil(toMin(iv.open) / step) * step; m + duration <= toMin(iv.close); m += step) if (date !== today || m > nowMinute) set.add(m);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Quick availability search. A plain GET form to /book (works without JavaScript); with JS it uses
 * client-side navigation. Results come from the real availability API on the /book page.
 */
/** Bookings are for 1 to 4 players. */
const MAX_PLAYERS = 4;

export function QuickBook({ branches, rules, consoles, games = [], today, nowMinute, initial, variant = 'bar' }: {
  branches: Branch[];
  /** Game names to pick from (each cafe station is set up for one game); the choice narrows the results on /book. */
  games?: string[];
  rules: BookingRules;
  consoles: ConsoleType[];
  today: string;
  nowMinute: number;
  initial?: Partial<QuickBookValues>;
  variant?: 'bar' | 'panel';
}) {
  const t = useT();
  const step = Math.max(15, rules.slotIncrementMinutes);
  const durations = useMemo(() => {
    const out: number[] = [];
    for (let d = Math.max(step, rules.minBookingMinutes); d <= Math.min(rules.maxBookingMinutes, 480); d += step) out.push(d);
    return out;
  }, [rules, step]);
  const dates = useMemo(() => Array.from({ length: Math.min(rules.maxAdvanceDays, 30) + 1 }, (_, i) => addDaysIso(today, i)), [today, rules.maxAdvanceDays]);

  const [branchId, setBranchId] = useState(initial?.branchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const [duration, setDuration] = useState(initial?.durationMinutes && durations.includes(initial.durationMinutes) ? initial.durationMinutes : (durations.find((d) => d >= 60) ?? durations[0] ?? 60));
  // Open on the first day that still has start times (late at night "today" may already be closed).
  const [date, setDate] = useState(() =>
    initial?.date && dates.includes(initial.date) ? initial.date : (dates.find((d) => startOptions(branches, branchId || undefined, d, today, nowMinute, duration, step).length > 0) ?? today),
  );
  const [game, setGame] = useState(initial?.game && games.includes(initial.game) ? initial.game : '');
  const [players, setPlayers] = useState(Math.min(MAX_PLAYERS, Math.max(1, initial?.players ?? 1)));
  const [consoleType, setConsole] = useState(initial?.consoleType ?? '');
  const options = startOptions(branches, branchId || undefined, date, today, nowMinute, duration, step);
  const [start, setStart] = useState<number>(initial?.startMinute ?? -1);
  const startValue = options.includes(start) ? start : (options[0] ?? -1);

  const dateLabel = (d: string) => (d === today ? t('today') : d === addDaysIso(today, 1) ? t('tomorrow') : fmtDate(`${d}T12:00:00Z`, 'UTC', { weekday: 'short', day: 'numeric', month: 'short' }, t.locale));

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (startValue < 0) return;
    const p = new URLSearchParams({ date, startMinute: String(startValue), durationMinutes: String(duration), players: String(players) });
    if (game) p.set('game', game);
    if (branchId) p.set('branchId', branchId);
    if (consoleType) p.set('consoleType', consoleType);
    void navigate(`/book?${p}`);
  };

  const field = 'block w-full min-w-0 appearance-none rounded-xl border border-line bg-bg/70 px-3 py-3 text-sm text-ink outline-none transition-colors focus:border-brand-2';
  const label = 'mb-1.5 block text-xs font-medium text-muted';
  const grid = variant === 'bar' ? 'grid grid-cols-2 gap-3 lg:grid-cols-[repeat(var(--cols),minmax(0,1fr))_auto] lg:items-end' : 'grid grid-cols-2 gap-4';
  const cols = 4 + (games.length > 0 ? 1 : 0) + (branches.length > 1 ? 1 : 0) + (consoles.length > 1 ? 1 : 0);

  return (
    <form action="/book" method="get" onSubmit={submit} aria-label={t('book_title')} className={`qb ${grid}`} style={{ ['--cols' as string]: cols }}>
      {games.length > 0 && (
        <div>
          <label className={label} htmlFor="qb-game">{t('book_game')}</label>
          <select id="qb-game" name="game" className={field} value={game} onChange={(e) => setGame(e.target.value)}>
            <option value="">{t('book_any_game')}</option>
            {games.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </div>
      )}
      {branches.length > 1 && (
        <div>
          <label className={label} htmlFor="qb-branch">{t('branch')}</label>
          <select id="qb-branch" name="branchId" className={field} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">{t('book_any')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className={label} htmlFor="qb-date">{t('book_date')}</label>
        <select id="qb-date" name="date" className={field} value={date} onChange={(e) => setDate(e.target.value)}>
          {dates.map((d) => <option key={d} value={d}>{dateLabel(d)}</option>)}
        </select>
      </div>
      <div>
        <label className={label} htmlFor="qb-time">{t('book_time')}</label>
        <select id="qb-time" name="startMinute" className={field} value={startValue} onChange={(e) => setStart(Number(e.target.value))} disabled={!options.length} aria-describedby={options.length ? undefined : 'qb-closed'}>
          {options.length ? options.map((m) => <option key={m} value={m}>{minuteLabel(m)}</option>) : <option value={-1}>{t('closed')}</option>}
        </select>
      </div>
      <div>
        <label className={label} htmlFor="qb-dur">{t('book_duration')}</label>
        <select id="qb-dur" name="durationMinutes" className={field} value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
          {durations.map((d) => <option key={d} value={d}>{durationLabel(d, t.locale)}</option>)}
        </select>
      </div>
      <div>
        <label className={label} htmlFor="qb-players">{t('book_players')}</label>
        <select id="qb-players" name="players" className={field} value={players} onChange={(e) => setPlayers(Number(e.target.value))}>
          {Array.from({ length: MAX_PLAYERS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      {consoles.length > 1 && (
        <div>
          <label className={label} htmlFor="qb-console">{t('book_console')}</label>
          <select id="qb-console" name="consoleType" className={field} value={consoleType} onChange={(e) => setConsole(e.target.value)}>
            <option value="">{t('book_any')}</option>
            {consoles.map((c) => <option key={c} value={c}>{consoleLabel(c)}</option>)}
          </select>
        </div>
      )}
      <div className={variant === 'panel' ? 'col-span-2' : 'col-span-2 lg:col-span-1'}>
        <button type="submit" disabled={startValue < 0} className="w-full whitespace-nowrap rounded-xl bg-brand-action px-6 py-3 text-sm font-semibold text-on-brand shadow-glow transition-[transform,opacity] hover:-translate-y-px disabled:cursor-not-allowed disabled:opacity-50">
          {t('book_search')}
        </button>
        {!options.length && <p id="qb-closed" className="mt-2 text-xs text-muted">{t('book_closed')}</p>}
      </div>
    </form>
  );
}

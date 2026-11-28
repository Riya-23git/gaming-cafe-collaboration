import { useEffect, useMemo, useRef, useState } from 'react';
import { minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';

/** Response of GET /api/v1/public/schedule?date= (minutes are from the cafe's local midnight). */
export interface DaySchedule {
  date: string;
  slotMinutes: number;
  nowMinute: number;
  stations: Array<{
    id: string;
    name: string;
    code: string;
    consoleType: string;
    branchId: string;
    maxPlayers: number;
    operational: boolean;
    hours: Array<{ open: number; close: number }>;
    busy: number[];
    maintenance: Array<{ from: number; to: number }>;
  }>;
}

const CELL = 30; // minutes per block
const ROW = 180; // minutes per row (3 hours = 6 blocks)
const PERIODS = [
  { key: 'twilight', label: 'tl_twilight', icon: '🌙', from: 0, to: 360 },
  { key: 'morning', label: 'tl_morning', icon: '🌤️', from: 360, to: 720 },
  { key: 'noon', label: 'tl_noon', icon: '☀️', from: 720, to: 1080 },
  { key: 'evening', label: 'tl_evening', icon: '🌆', from: 1080, to: 1440 },
] as const;

type CellState = 'free' | 'booked' | 'closed' | 'past';

const cache = new Map<string, DaySchedule>();

/**
 * Day timeline like a cinema seat map: 30-minute blocks in 3-hour rows, grouped into Twilight / Morning / Noon /
 * Evening. Free blocks are clickable and pick the start time; booked, closed and past blocks are not.
 * "Free" means at least one matching station (the chosen game's station, or any station) has that block open.
 */
export function SlotTimeline({ date, game, players, branchId, start, duration, onPick }: {
  date: string;
  game: string;
  players: number;
  branchId?: string;
  start: number;
  duration: number;
  onPick: (minute: number) => void;
}) {
  const t = useT();
  const [data, setData] = useState<DaySchedule | null>(cache.get(`${date}|${branchId ?? ''}`) ?? null);
  const [error, setError] = useState(false);
  const [period, setPeriod] = useState<string | null>(null);
  const key = `${date}|${branchId ?? ''}`;
  const req = useRef(0);

  useEffect(() => {
    const hit = cache.get(key);
    if (hit) { setData(hit); setError(false); return; }
    const id = ++req.current;
    setData(null);
    setError(false);
    const qs = new URLSearchParams({ date, ...(branchId ? { branchId } : {}) });
    fetch(`/api/v1/public/schedule?${qs}`, { headers: { accept: 'application/json' } })
      .then((r) => r.json() as Promise<{ ok: boolean; data: DaySchedule }>)
      .then((b) => {
        if (id !== req.current) return;
        if (!b.ok) throw new Error('schedule');
        cache.set(key, b.data);
        setData(b.data);
      })
      .catch(() => id === req.current && setError(true));
  }, [key, date, branchId]);

  const stations = useMemo(() => {
    if (!data) return [];
    const fit = data.stations.filter((s) => s.maxPlayers >= players);
    return game ? fit.filter((s) => s.name.trim().toLowerCase() === game.trim().toLowerCase()) : fit;
  }, [data, game, players]);

  const stateOf = (m: number): CellState => {
    if (!data) return 'closed';
    const isOpen = (s: DaySchedule['stations'][number]) => s.hours.some((h) => m >= h.open && m + CELL <= h.close);
    const openSt = stations.filter(isOpen);
    if (!openSt.length) return 'closed';
    if (m < data.nowMinute) return 'past';
    const free = openSt.some((s) => s.operational && !s.busy.some((b) => b >= m && b < m + CELL) && !s.maintenance.some((x) => x.from < m + CELL && x.to > m));
    return free ? 'free' : 'booked';
  };

  // Periods that have any opening at all; default to the one holding the chosen start, else the first.
  const periods = useMemo(() => {
    if (!data) return [];
    return PERIODS.filter((p) => stations.some((s) => s.hours.some((h) => h.open < p.to && h.close > p.from)));
  }, [data, stations]);
  const active = periods.find((p) => p.key === period) ?? periods.find((p) => start >= p.from && start < p.to) ?? periods[0];

  if (error) return <p className="tl-msg">{t('tl_error')}</p>;
  if (!data) return <div className="tl-loading" aria-busy="true">{Array.from({ length: 12 }, (_, i) => <span key={i} />)}</div>;
  if (!active) return <p className="tl-msg">{t('tl_closed_day')}</p>;

  const rows: number[] = [];
  // Only rows with at least one opening hour block (skip e.g. 6-9 am when the cafe opens at 10).
  for (let r = active.from; r < active.to; r += ROW) {
    if (Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).some((m) => stateOf(m) !== 'closed')) rows.push(r);
  }
  const inPick = (m: number) => start >= 0 && m >= start && m < start + duration;

  return (
    <div className="tl">
      <div className="tl-tabs" role="tablist" aria-label="Time of day">
        {periods.map((p) => (
          <button key={p.key} type="button" role="tab" aria-selected={p.key === active.key} className={`tl-tab${p.key === active.key ? ' is-on' : ''}`} onClick={() => setPeriod(p.key)}>
            {p.key === active.key && <span aria-hidden>{p.icon}</span>}{t(p.label)}
          </button>
        ))}
      </div>

      {rows.map((r) => (
        <div key={r} className="tl-row">
          <div className="tl-scale" aria-hidden>
            {Array.from({ length: ROW / CELL + 1 }, (_, i) => r + i * CELL).map((m, i) => (
              <span key={m} className={i % 2 === 0 ? 'tl-hour' : 'tl-dot'}>{i % 2 === 0 ? minuteLabel(m % 1440).replace(':00', '') : '•'}</span>
            ))}
          </div>
          <div className="tl-bar" role="group" aria-label={`${minuteLabel(r)} to ${minuteLabel(r + ROW)}`}>
            {Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).map((m) => {
              const st = stateOf(m);
              const pick = inPick(m);
              return (
                <button
                  key={m}
                  type="button"
                  className={`tl-cell is-${st}${pick ? ' is-pick' : ''}${pick && m === start ? ' is-start' : ''}`}
                  disabled={st !== 'free'}
                  aria-pressed={pick}
                  aria-label={`${minuteLabel(m)}: ${st === 'free' ? 'available' : st}`}
                  title={`${minuteLabel(m)} to ${minuteLabel(m + CELL)} · ${st === 'free' ? 'Available' : st === 'booked' ? 'Booked' : st === 'past' ? 'Past' : 'Closed'}`}
                  onClick={() => onPick(m)}
                />
              );
            })}
          </div>
        </div>
      ))}

      <ul className="tl-legend" aria-label="Legend">
        <li><i className="is-free" />{t('tl_available')}</li>
        <li><i className="is-booked" />{t('tl_booked')}</li>
        <li><i className="is-pick" />{t('tl_yours')}</li>
        <li><i className="is-closed" />{t('tl_closed')}</li>
      </ul>
    </div>
  );
}

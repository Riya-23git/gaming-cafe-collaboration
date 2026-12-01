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

const CELL = 60; // minutes per seat (1-hour slots)
const ROW = 360; // minutes per row (6 hours = 6 seats)

type CellState = 'free' | 'booked' | 'closed' | 'past';

const cache = new Map<string, DaySchedule>();

/**
 * Day timeline like a cinema seat map: 1-hour seats in 6-hour rows, the whole day at once (opening hours only).
 * Free blocks are clickable and pick the start time; booked, closed and past blocks are not.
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

  if (error) return <p className="tl-msg">{t('tl_error')}</p>;
  if (!data) return <div className="tl-loading" aria-busy="true">{Array.from({ length: 12 }, (_, i) => <span key={i} />)}</div>;

  // The whole day at once (no Morning / Noon / Evening tabs): every 3-hour row that has at least one opening block,
  // so e.g. 6-9 am is skipped when the cafe opens at 10.
  const rows: number[] = [];
  for (let r = 0; r < 1440; r += ROW) {
    if (Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).some((m) => stateOf(m) !== 'closed')) rows.push(r);
  }
  if (!rows.length) return <p className="tl-msg">{t('tl_closed_day')}</p>;
  const inPick = (m: number) => start >= 0 && m >= start && m < start + duration;

  return (
    <div className="tl">
      {rows.map((r) => (
        <div key={r} className="tl-row">
          <span className="tl-rowlabel" aria-hidden>{minuteLabel(r % 1440).replace(':00', '')}</span>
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
                >
                  <Seat />
                  <span className="tl-seat-time" aria-hidden>{seatTime(m)}</span>
                </button>
              );
            })}
          </div>
          <span className="tl-rowlabel" aria-hidden>{minuteLabel((r + ROW) % 1440).replace(':00', '')}</span>
        </div>
      ))}

      <ul className="tl-legend" aria-label="Legend">
        <li><i className="tl-cell is-free"><Seat /></i>{t('tl_available')}</li>
        <li><i className="tl-cell is-booked"><Seat /></i>{t('tl_booked')}</li>
        <li><i className="tl-cell is-free is-pick"><Seat /></i>{t('tl_yours')}</li>
        <li><i className="tl-cell is-closed"><Seat /></i>{t('tl_closed')}</li>
      </ul>

      <div className="tl-petals" aria-hidden>
        {Array.from({ length: 9 }, (_, i) => <span key={i} />)}
      </div>
    </div>
  );
}

/** "12:30" style label shown on the seat's backrest. */
function seatTime(m: number) {
  const h = Math.floor((m % 1440) / 60) % 12 || 12;
  return `${h}:${String(m % 60).padStart(2, '0')}`;
}

/** Cinema seat drawn with currentColor: two armrests, a backrest and a cushion. */
function Seat() {
  return (
    <svg className="tl-seat" viewBox="0 0 40 40" aria-hidden focusable="false">
      <rect className="tl-seat-arm" x="1.5" y="15" width="7" height="22" rx="3.5" />
      <rect className="tl-seat-arm" x="31.5" y="15" width="7" height="22" rx="3.5" />
      <rect className="tl-seat-back" x="7.5" y="2.5" width="25" height="27" rx="6.5" />
      <rect className="tl-seat-base" x="7.5" y="27" width="25" height="9.5" rx="3" />
    </svg>
  );
}

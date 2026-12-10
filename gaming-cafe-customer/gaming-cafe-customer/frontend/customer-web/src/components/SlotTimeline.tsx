import { minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { setupFreeFor, type DaySchedule } from './useDaySchedule.js';

export type { DaySchedule } from './useDaySchedule.js';

const CELL = 60; // minutes per seat (1-hour slots)
const WIDE_ROW = 360; // minutes per row (6 hours = 6 seats)
const COMPACT_ROW = 240; // phone: 4 seats per row so each seat stays readable

type CellState = 'free' | 'booked' | 'closed' | 'past';

/**
 * One setup's day, like a cinema seat map: 1-hour seats in 6-hour rows (opening hours only). Every setup has its
 * own slots, so only the chosen setup's bookings colour the seats. Free seats pick the time; a booked seat is
 * tappable too and asks the page to suggest the other setups free at that time; closed and past seats do nothing.
 */
export function SlotTimeline({ data, error, stationId, start, duration, windows, onPick, onBooked, compact }: {
  data: DaySchedule | null;
  error: boolean;
  stationId: string;
  start: number;
  duration: number;
  /** Several selected sessions (one customer, separate times), drawn like start/duration. */
  windows?: Array<{ start: number; duration: number }>;
  onPick: (minute: number) => void;
  onBooked: (minute: number) => void;
  /** Narrow space (phone): 4 seats per row instead of 6. */
  compact?: boolean;
}) {
  const ROW = compact ? COMPACT_ROW : WIDE_ROW;
  const t = useT();
  const station = data?.stations.find((s) => s.id === stationId);

  const stateOf = (m: number): CellState => {
    if (!data || !station) return 'closed';
    if (!station.hours.some((h) => m >= h.open && m + CELL <= h.close)) return 'closed';
    if (m < data.nowMinute) return 'past';
    return setupFreeFor(station, m, m + CELL, data.nowMinute) ? 'free' : 'booked';
  };

  if (error) return <p className="tl-msg">{t('tl_error')}</p>;
  if (!data) return <div className="tl-loading" aria-busy="true">{Array.from({ length: 12 }, (_, i) => <span key={i} />)}</div>;
  if (!station) return <p className="tl-msg">This setup is not taking bookings right now. Please pick another setup.</p>;

  const rows: number[] = [];
  for (let r = 0; r < 1440; r += ROW) {
    if (Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).some((m) => stateOf(m) !== 'closed')) rows.push(r);
  }
  if (!rows.length) return <p className="tl-msg">{t('tl_closed_day')}</p>;
  // Any seat the picked window touches (a 4:30 start lights the 4:00 seat too).
  const inPick = (m: number) => (start >= 0 && m < start + duration && m + CELL > start) || Boolean(windows?.some((w) => m < w.start + w.duration && m + CELL > w.start));
  const isStart = (m: number) => (start >= 0 && m <= start && start < m + CELL) || Boolean(windows?.some((w) => m <= w.start && w.start < m + CELL));

  return (
    <div className={`tl${compact ? " tl-compact" : ""}`}>
      {rows.map((r) => (
        <div key={r} className="tl-row">
          <span className="tl-rowlabel" aria-hidden>{minuteLabel(r % 1440).replace(':00', '')}</span>
          <div className="tl-bar" role="group" aria-label={`${station.name}: ${minuteLabel(r)} to ${minuteLabel(r + ROW)}`}>
            {Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).map((m) => {
              const st = stateOf(m);
              const pick = inPick(m);
              return (
                <button
                  key={m}
                  type="button"
                  className={`tl-cell is-${st}${pick ? ' is-pick' : ''}${pick && isStart(m) ? ' is-start' : ''}`}
                  disabled={st === 'closed' || st === 'past'}
                  aria-pressed={pick}
                  aria-label={`${station.name} ${minuteLabel(m)}: ${st === 'free' ? 'available' : st}`}
                  title={`${minuteLabel(m)} to ${minuteLabel(m + CELL)} · ${st === 'free' ? 'Available' : st === 'booked' ? 'Booked' : st === 'past' ? 'Past' : 'Closed'}`}
                  onClick={() => (st === 'booked' ? onBooked(m) : onPick(m))}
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

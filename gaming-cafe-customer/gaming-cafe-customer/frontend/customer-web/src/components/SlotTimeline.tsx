import { minuteLabel } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { setupFreeFor, type DaySchedule } from './useDaySchedule.js';

export type { DaySchedule } from './useDaySchedule.js';


type CellState = 'free' | 'booked' | 'closed' | 'past';

/**
 * One setup's day, like a cinema seat map: 1-hour seats (opening hours only) split into AM and PM, 6 per row. Every setup has its
 * own slots, so only the chosen setup's bookings colour the seats. Free seats pick the time; a booked seat is
 * tappable too and asks the page to suggest the other setups free at that time; closed and past seats do nothing.
 */
export function SlotTimeline({ data, error, stationId, start, duration, windows, onPick, onBooked, compact, cell = 60 }: {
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
  /** Minutes per seat: 60 (1-hour slots) or 30 (30-minute slots), from the time length the customer chose. */
  cell?: number;
}) {
  const CELL = cell;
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

  // Only the opening hours, split into AM (up to the 12 o'clock hour) and PM (from 1:00).
  const open: number[] = [];
  for (let m = 0; m < 1440; m += CELL) if (stateOf(m) !== 'closed') open.push(m);
  if (!open.length) return <p className="tl-msg">{t('tl_closed_day')}</p>;
  const groups = (['AM', 'PM'] as const)
    .map((key) => {
      const cells = open.filter((m) => (key === 'AM' ? m < 780 : m >= 780));
      return { key, cells };
    })
    .filter((g) => g.cells.length);
  // Any seat the picked window touches (a 4:30 start lights the 4:00 seat too).
  const inPick = (m: number) => (start >= 0 && m < start + duration && m + CELL > start) || Boolean(windows?.some((w) => m < w.start + w.duration && m + CELL > w.start));

  return (
    <div className={`tl tl-simple${compact ? " tl-compact" : ""}`}>
      {groups.map((g) => (
        <section key={g.key} className="tl-group" aria-label={`${g.key} slots`}>
          <p className="tl-group-head">
            <span className="tl-ampm">{g.key}</span>
            <span className="tl-group-range">{hourOnly(g.cells[0]!)} – {hourOnly(g.cells[g.cells.length - 1]!)}</span>
          </p>
          <div className="tl-chips" role="group" aria-label={`${station.name} ${g.key} slots`}>
            {g.cells.map((m) => {
              const st = stateOf(m);
              const pick = inPick(m);
              return (
                <button
                  key={m}
                  type="button"
                  className={`tl-chip is-${st}${pick ? ' is-pick' : ''}`}
                  disabled={st === 'closed' || st === 'past'}
                  aria-pressed={pick}
                  aria-label={`${station.name} ${minuteLabel(m)}: ${st === 'free' ? 'available' : st}`}
                  title={`${minuteLabel(m)} to ${minuteLabel(m + CELL)} · ${st === 'free' ? 'Available' : st === 'booked' ? 'Booked' : st === 'past' ? 'Past' : 'Closed'}`}
                  onClick={() => (st === 'booked' ? onBooked(m) : onPick(m))}
                >
                  {seatTime(m)}
                </button>
              );
            })}
          </div>
        </section>
      ))}

      <ul className="tl-legend tl-legend-simple" aria-label="Legend">
        <li><i className="tl-dot is-free" />{t('tl_available')}</li>
        <li><i className="tl-dot is-booked" />{t('tl_booked')}</li>
        <li><i className="tl-dot is-pick" />{t('tl_yours')}</li>
        <li><i className="tl-dot is-closed" />{t('tl_closed')}</li>
      </ul>
    </div>
  );
}

/** "10" style hour for the AM / PM headings. */
function hourOnly(m: number) {
  return String(Math.floor((m % 1440) / 60) % 12 || 12);
}

/** "12:30" style label shown on the seat's backrest. */
function seatTime(m: number) {
  const h = Math.floor((m % 1440) / 60) % 12 || 12;
  return `${h}:${String(m % 60).padStart(2, '0')}`;
}


import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api.js';
import { useLiveQueries } from '../services/live.js';

/** GET /api/v1/public/schedule?date= — the same day plan the customer website shows (minutes from local midnight). */
export interface DaySchedule {
  date: string;
  nowMinute: number;
  stations: Array<{ id: string; name: string; operational: boolean; hours: Array<{ open: number; close: number }>; busy: number[]; maintenance: Array<{ from: number; to: number }> }>;
}


type SchedStation = DaySchedule['stations'][number];
/** True when the setup can take a booking from `from` to `to` (same rule as the customer website). */
export function setupFreeFor(s: SchedStation, from: number, to: number, nowMinute: number): boolean {
  if (!s.operational || from < nowMinute) return false;
  if (!s.hours.some((h) => from >= h.open && to <= h.close)) return false;
  if (s.busy.some((b) => b < to && b + 15 > from)) return false;
  return !s.maintenance.some((x) => x.from < to && x.to > from);
}
/** Free 1-hour slots a setup still has that day: -1 = not taking bookings (switched off / maintenance / not listed). */
export function freeHours(d: DaySchedule | undefined, id: string): number | null {
  if (!d) return null;
  const s = d.stations.find((x) => x.id === id);
  if (!s || !s.operational) return -1;
  let n = 0;
  for (const h of s.hours) for (let m = Math.ceil(h.open / 60) * 60; m + 60 <= h.close; m += 60) if (setupFreeFor(s, m, m + 60, d.nowMinute)) n++;
  return n;
}
/** Badge text + tone for a free-hours count (same words as the customer website). */
export function availabilityBadge(free: number | null): { text: string; tone: 'is-free' | 'is-full' | '' } {
  if (free === null) return { text: 'Checking…', tone: '' };
  if (free < 0) return { text: 'Not available', tone: 'is-full' };
  if (free === 0) return { text: 'Fully booked', tone: 'is-full' };
  return { text: `${free} ${free === 1 ? 'slot' : 'slots'} free`, tone: 'is-free' };
}
const PER_ROW = 6; // six seats per row
type State = 'free' | 'booked' | 'closed' | 'past';

const label = (m: number) => {
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60 ? `:${String(m % 60).padStart(2, '0')}` : '';
  return `${h % 12 || 12}${mm}${h < 12 || h === 24 ? ' am' : ' pm'}`;
};
const seatTime = (m: number) => `${Math.floor((m % 1440) / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')}`;

/** Shared status colours (same as the customer booking page): booked #DC3545 · available #22C55E · your slot #8B5CF6 · closed #6B7280. */
const TONE: Record<State | 'pick' | 'clash', string> = {
  free: 'text-[#22c55e] hover:-translate-y-0.5 hover:drop-shadow-[0_0_8px_rgba(34,197,94,0.6)] cursor-pointer',
  booked: 'text-[#dc3545] cursor-pointer',
  closed: 'text-[#6b7280] cursor-not-allowed',
  past: 'text-[#6b7280] opacity-50 cursor-not-allowed',
  pick: 'text-[#8b5cf6] drop-shadow-[0_0_12px_rgba(139,92,246,0.75)] cursor-pointer',
  clash: 'text-[#dc3545] ring-2 ring-[#8b5cf6] rounded-xl cursor-pointer',
};

function Seat() {
  return (
    <svg viewBox="0 0 40 40" className="h-full w-full" aria-hidden focusable="false">
      <rect x="1.5" y="15" width="7" height="22" rx="3.5" fill="currentColor" stroke="rgba(106,20,49,.35)" strokeWidth="1.5" />
      <rect x="31.5" y="15" width="7" height="22" rx="3.5" fill="currentColor" stroke="rgba(106,20,49,.35)" strokeWidth="1.5" />
      <rect x="7.5" y="2.5" width="25" height="27" rx="6.5" fill="currentColor" stroke="rgba(106,20,49,.35)" strokeWidth="1.5" />
      <rect x="7.5" y="27" width="25" height="9.5" rx="3" fill="currentColor" stroke="rgba(106,20,49,.35)" strokeWidth="1.5" />
    </svg>
  );
}

/**
 * Cinema-seat day plan for the booking desk: one seat per hour, six per row, the whole opening day at once.
 * Green = free on every picked game (or on any game when none is picked yet), red = booked, grey = closed or past,
 * purple = the selected time (start + duration). Tapping a green seat sets the start time.
 */
export function SlotSeats({ date, stationIds, start, duration, onPick, onBooked, windows, cell = 60 }: {
  date: string;
  stationIds: string[];
  start: number | null;
  duration: number;
  onPick: (minute: number) => void;
  /** Several selected sessions (one customer, separate times); drawn like start/duration. */
  windows?: Array<{ start: number; duration: number }>;
  /** A booked seat was tapped: the other setups that are free for that hour (empty = none). */
  onBooked?: (minute: number, freeSetups: Array<{ id: string; name: string }>) => void;
  /** Minutes per seat: 60 (1-hour slots) or 30 (30-minute slots), from the chosen time length. */
  cell?: number;
}) {
  const CELL = cell;
  const q = useQuery({
    queryKey: ['desk-schedule', date],
    queryFn: () => api.get<DaySchedule>(`/api/v1/public/schedule?date=${date}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    refetchInterval: 30_000,
    retry: false,
  });
  useLiveQueries(['booking', 'session', 'floor'], [['desk-schedule', date]]);

  if (q.isPending) return <div className="grid grid-cols-6 gap-2 py-2" aria-busy="true">{Array.from({ length: 12 }, (_, i) => <span key={i} className="h-14 animate-pulse rounded-xl bg-white/5" />)}</div>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message || 'Could not load the time slots'}</p>;
  const d = q.data!;
  const chosen = stationIds.length ? d.stations.filter((s) => stationIds.includes(s.id)) : d.stations;
  const isOpen = (s: DaySchedule['stations'][number], m: number) => s.hours.some((h) => m >= h.open && m + CELL <= h.close);
  const isFree = (s: DaySchedule['stations'][number], m: number) => s.operational && !s.busy.some((b) => b >= m && b < m + CELL) && !s.maintenance.some((x) => x.from < m + CELL && x.to > m);
  const stateOf = (m: number): State => {
    const open = stationIds.length ? (chosen.length && chosen.every((s) => isOpen(s, m)) ? chosen : []) : chosen.filter((s) => isOpen(s, m));
    if (!open.length) return 'closed';
    if (m + CELL <= d.nowMinute) return 'past';
    const free = stationIds.length ? open.every((s) => isFree(s, m)) : open.some((s) => isFree(s, m));
    return free ? 'free' : 'booked';
  };

  // Only the opening hours, split into AM (up to the 12:xx slots) and PM (1:00 onwards), six seats per row.
  const open: number[] = [];
  for (let m = 0; m < 1440; m += CELL) if (stateOf(m) !== 'closed') open.push(m);
  if (!open.length) return <p className="text-sm text-muted">The cafe is closed on this day.</p>;
  const per = PER_ROW;
  const groups = (['AM', 'PM'] as const)
    .map((key) => {
      const cells = open.filter((m) => (key === 'AM' ? m < 780 : m >= 780));
      const rows: number[][] = [];
      for (let i = 0; i < cells.length; i += per) rows.push(cells.slice(i, i + per));
      return { key, cells, rows };
    })
    .filter((g) => g.cells.length);
  const hourOnly = (m: number) => String(Math.floor((m % 1440) / 60) % 12 || 12);
  const inPick = (m: number) => (start !== null && m < start + duration && m + CELL > start) || Boolean(windows?.some((w) => m < w.start + w.duration && m + CELL > w.start));

  return (
    <div className="rounded-2xl border border-line bg-black/20 p-3 sm:p-4">
      <div className="space-y-4">
        {groups.map((g, gi) => (
          <section key={g.key} aria-label={`${g.key} slots`} className={gi ? 'border-t border-dashed border-line pt-4' : ''}>
            <p className="mb-3 flex items-center justify-center gap-2">
              <span className="rounded-full bg-[#6a1431] px-3 py-0.5 text-xs font-extrabold tracking-widest text-white">{g.key}</span>
              <span className="text-sm font-bold">{hourOnly(g.cells[0]!)} – {hourOnly(g.cells[g.cells.length - 1]!)}</span>
            </p>
            <div className="space-y-3">
              {g.rows.map((row) => (
                <div key={row[0]} className="flex items-center gap-2 sm:gap-3">
                  <span className="hidden w-12 shrink-0 text-right text-xs font-semibold text-muted sm:block">{label(row[0]!)}</span>
                  <div className="mx-auto grid max-w-[24rem] flex-1 justify-center gap-1.5 sm:gap-2" style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 3.25rem))` }} role="group" aria-label={`${label(row[0]!)} to ${label(row[row.length - 1]! + CELL)}`}>
                    {row.map((m) => {
                      const st = stateOf(m);
                      const pick = inPick(m);
                      const tone = pick ? (st === 'free' ? TONE.pick : TONE.clash) : TONE[st];
                      return (
                        <button
                          key={m}
                          type="button"
                          disabled={st !== 'free' && !pick && !(st === 'booked' && onBooked)}
                          aria-pressed={pick}
                          aria-label={`${seatTime(m)} ${m % 1440 < 780 ? 'AM' : 'PM'}: ${pick ? 'selected' : st === 'free' ? 'available' : st}`}
                          title={`${seatTime(m)} · ${st === 'free' ? 'Available' : st === 'booked' ? 'Booked' : st === 'past' ? 'Past' : 'Closed'}`}
                          onClick={() => {
                            if (st === 'free') onPick(m);
                            else if (st === 'booked' && onBooked) {
                              const others = d.stations.filter((s) => !stationIds.includes(s.id) && isOpen(s, m) && isFree(s, m) && m + CELL > d.nowMinute);
                              onBooked(m, others.map((s) => ({ id: s.id, name: s.name })));
                            }
                          }}
                          className={`relative mx-auto aspect-square w-full max-w-[3.25rem] transition ${tone}`}
                        >
                          <Seat />
                          <span className={`absolute inset-x-0 top-[24%] text-center text-[9px] font-bold sm:text-[10px] ${pick ? 'text-white' : st === 'free' ? 'text-[#052e16]' : st === 'booked' ? 'text-white' : 'text-transparent'}`} aria-hidden>{seatTime(m)}</span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="hidden w-12 shrink-0 text-xs font-semibold text-muted sm:block">{label(row[row.length - 1]! + CELL)}</span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      <ul className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-2 text-xs text-muted" aria-label="Legend">
        {([['free', 'Available'], ['booked', 'Booked'], ['pick', 'Your slot'], ['closed', 'Closed / past']] as const).map(([k, t]) => (
          <li key={k} className="flex items-center gap-1.5"><span className={`inline-block h-5 w-5 ${TONE[k].split(' ')[0]}`}><Seat /></span>{t}</li>
        ))}
      </ul>
    </div>
  );
}

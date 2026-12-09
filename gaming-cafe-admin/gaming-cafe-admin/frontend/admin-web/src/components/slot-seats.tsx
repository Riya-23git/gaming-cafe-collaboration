import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api.js';
import { useLiveQueries } from '../services/live.js';

/** GET /api/v1/public/schedule?date= — the same day plan the customer website shows (minutes from local midnight). */
interface DaySchedule {
  date: string;
  nowMinute: number;
  stations: Array<{ id: string; name: string; operational: boolean; hours: Array<{ open: number; close: number }>; busy: number[]; maintenance: Array<{ from: number; to: number }> }>;
}

const CELL = 60; // one seat = one hour
const ROW = 360; // six seats per row
type State = 'free' | 'booked' | 'closed' | 'past';

const label = (m: number) => {
  const h = Math.floor((m % 1440) / 60);
  return `${h % 12 || 12}${h < 12 || h === 24 ? ' am' : ' pm'}`;
};
const seatTime = (m: number) => `${Math.floor((m % 1440) / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')}`;

const TONE: Record<State | 'pick' | 'clash', string> = {
  free: 'text-[#fbe3ea] hover:-translate-y-0.5 hover:text-white cursor-pointer',
  booked: 'text-[#ef4444] cursor-not-allowed',
  closed: 'text-[#1a0a10] cursor-not-allowed',
  past: 'text-[#1a0a10] cursor-not-allowed',
  pick: 'text-[#22c55e] drop-shadow-[0_0_12px_rgba(34,197,94,0.75)] cursor-pointer',
  clash: 'text-[#ef4444] ring-2 ring-white rounded-xl cursor-pointer',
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
export function SlotSeats({ date, stationIds, start, duration, onPick }: { date: string; stationIds: string[]; start: number | null; duration: number; onPick: (minute: number) => void }) {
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

  const rows: number[] = [];
  for (let r = 0; r < 1440; r += ROW) if (Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).some((m) => stateOf(m) !== 'closed')) rows.push(r);
  if (!rows.length) return <p className="text-sm text-muted">The cafe is closed on this day.</p>;
  const inPick = (m: number) => start !== null && m < start + duration && m + CELL > start;

  return (
    <div className="rounded-2xl border border-line bg-black/20 p-3 sm:p-4">
      <div className="space-y-3">
        {rows.map((r) => (
          <div key={r} className="flex items-center gap-2 sm:gap-3">
            <span className="hidden w-12 shrink-0 text-right text-xs font-semibold text-muted sm:block">{label(r)}</span>
            <div className="mx-auto grid max-w-[24rem] flex-1 grid-cols-6 gap-1.5 sm:gap-2" role="group" aria-label={`${label(r)} to ${label(r + ROW)}`}>
              {Array.from({ length: ROW / CELL }, (_, i) => r + i * CELL).map((m) => {
                const st = stateOf(m);
                const pick = inPick(m);
                const tone = pick ? (st === 'free' ? TONE.pick : TONE.clash) : TONE[st];
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={st !== 'free' && !pick}
                    aria-pressed={pick}
                    aria-label={`${seatTime(m)} ${m % 1440 < 720 ? 'AM' : 'PM'}: ${pick ? 'selected' : st === 'free' ? 'available' : st}`}
                    title={`${seatTime(m)} · ${st === 'free' ? 'Available' : st === 'booked' ? 'Booked' : st === 'past' ? 'Past' : 'Closed'}`}
                    onClick={() => st === 'free' && onPick(m)}
                    className={`relative mx-auto aspect-square w-full max-w-[3.25rem] transition ${tone}`}
                  >
                    <Seat />
                    <span className={`absolute inset-x-0 top-[24%] text-center text-[9px] font-bold sm:text-[10px] ${pick ? 'text-[#052e16]' : st === 'free' ? 'text-[#4a0d24]' : 'text-transparent'}`} aria-hidden>{seatTime(m)}</span>
                  </button>
                );
              })}
            </div>
            <span className="hidden w-12 shrink-0 text-xs font-semibold text-muted sm:block">{label(r + ROW)}</span>
          </div>
        ))}
      </div>
      <ul className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-2 text-xs text-muted" aria-label="Legend">
        {([['free', 'Available'], ['booked', 'Booked'], ['pick', 'Selected'], ['closed', 'Closed / past']] as const).map(([k, t]) => (
          <li key={k} className="flex items-center gap-1.5"><span className={`inline-block h-5 w-5 ${TONE[k].split(' ')[0]}`}><Seat /></span>{t}</li>
        ))}
      </ul>
    </div>
  );
}

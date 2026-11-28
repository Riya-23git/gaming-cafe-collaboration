import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, Button, Modal, Select, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText, PageHeader } from '../components/kit.js';
import { useLiveQueries, useNow } from '../services/live.js';
import { BookingPanel } from './bookings.js';
import { clock, LiveDot } from '../components/ops-kit.js';

/*
 * Station schedule. Day view: one row per station on a time axis (the branch's opening hours), bookings as blocks,
 * a "now" line. Week view: stations × 7 days with each booking listed. Clicking a booking opens the booking panel
 * (check in, extend, reschedule, cancel, bill).
 */

interface Cal {
  from: string;
  days: number;
  timezone: string;
  branch: { id: string; name: string; openingHours: Record<string, Array<{ open: string; close: string }>> };
  branches: Array<{ id: string; name: string }>;
  stations: Array<{ id: string; name: string; code: string; consoleType: string; status: string }>;
  bookings: Array<{ id: string; bookingNumber: string; stationId: string; status: string; source: string; startAt: string; endAt: string; durationMinutes: number; players: number; customerName: string | null; total: string; amountPaid: string }>;
  maintenance: Array<{ stationId: string; startsAt: string; endsAt: string | null; reason: string }>;
}

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const STATUS_STYLE: Record<string, string> = {
  HELD: 'border-amber-400/60 bg-amber-400/15',
  PENDING_PAYMENT: 'border-amber-400/60 bg-amber-400/15',
  CONFIRMED: 'border-cyan-400/60 bg-cyan-400/15',
  CHECKED_IN: 'border-violet-400/60 bg-violet-400/20',
  IN_PROGRESS: 'border-violet-400/80 bg-violet-400/30',
  COMPLETED: 'border-white/15 bg-white/5 text-muted',
  NO_SHOW: 'border-red-400/50 bg-red-400/10 text-muted line-through',
};
const isoToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const minuteOf = (iso: string) => {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
};
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Local calendar date of an instant (the cafe's devices run in the cafe's timezone). */
const dayOf = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

export function CalendarPage() {
  const [view, setView] = useState<'day' | 'week'>('day');
  const [from, setFrom] = useState(isoToday());
  const [branchId, setBranchId] = useState<string | null>(null);
  const days = view === 'day' ? 1 : 7;
  const q = useQuery({ queryKey: ['calendar', branchId ?? 'default', from, days], queryFn: () => api.get<Cal>(`/api/v1/admin/calendar?from=${from}&days=${days}${branchId ? `&branchId=${branchId}` : ''}`), refetchInterval: 120_000 });
  const connected = useLiveQueries(['booking', 'session'], [['calendar']]);
  const [open, setOpen] = useState<string | null>(null);
  const now = useNow(0, 60_000);

  const range = useMemo(() => {
    if (!q.data) return { start: 600, end: 1380 };
    const weekday = new Date(`${from}T12:00:00`).getDay();
    const iv = q.data.branch.openingHours[DAY_KEYS[weekday]!] ?? [];
    const start = iv.length ? Math.min(...iv.map((i) => toMin(i.open))) : 600;
    const end = iv.length ? Math.max(...iv.map((i) => toMin(i.close))) : 1380;
    const bookings = q.data.bookings.filter((b) => dayOf(b.startAt) === from);
    const s = Math.min(start, ...bookings.map((b) => minuteOf(b.startAt)));
    return { start: Math.floor(Math.max(0, s) / 60) * 60, end: Math.ceil(Math.min(1440, Math.max(end, start + 60)) / 60) * 60 };
  }, [q.data, from]);

  const step = view === 'day' ? 1 : 7;
  return (
    <section aria-labelledby="cal-title">
      <PageHeader
        title="Calendar"
        description={<span className="flex items-center gap-3"><LiveDot connected={connected} /> {q.data ? q.data.branch.name : ''}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {q.data && q.data.branches.length > 1 && (
              <Select aria-label="Branch" value={q.data.branch.id} onChange={(e) => setBranchId(e.target.value)}>{q.data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
            )}
            <div className="inline-flex rounded-full border border-line p-1" role="radiogroup" aria-label="View">
              {(['day', 'week'] as const).map((v) => <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)} className={`rounded-full px-3 py-1.5 text-sm ${view === v ? 'bg-white/10' : 'text-muted'}`}>{v === 'day' ? 'Day' : 'Week'}</button>)}
            </div>
            <Button variant="ghost" size="sm" onClick={() => setFrom(addDays(from, -step))} aria-label="Previous"><ChevronLeft className="h-4 w-4" aria-hidden /></Button>
            <Button variant="glass" size="sm" onClick={() => setFrom(isoToday())}>Today</Button>
            <Button variant="ghost" size="sm" onClick={() => setFrom(addDays(from, step))} aria-label="Next"><ChevronRight className="h-4 w-4" aria-hidden /></Button>
            <input type="date" aria-label="Go to date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm" />
          </div>
        }
      />
      {q.isPending && <Spinner />}
      {q.error && <Alert>{errText(q.error)}</Alert>}
      {q.data && view === 'day' && <DayView cal={q.data} range={range} now={now} date={from} onOpen={setOpen} />}
      {q.data && view === 'week' && <WeekView cal={q.data} from={from} onOpen={setOpen} />}
      <Modal open={Boolean(open)} onClose={() => setOpen(null)} title="Booking" size="lg">
        {open && <BookingPanel id={open} />}
      </Modal>
    </section>
  );
}

function DayView({ cal, range, now, date, onOpen }: { cal: Cal; range: { start: number; end: number }; now: number; date: string; onOpen: (id: string) => void }) {
  const span = range.end - range.start;
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => range.start + i * 60);
  const pct = (m: number) => `${((m - range.start) / span) * 100}%`;
  const today = date === isoToday();
  const nowMin = new Date(now).getHours() * 60 + new Date(now).getMinutes();
  return (
    <div className="overflow-x-auto rounded-2xl border border-line">
      <div className="min-w-[56rem]">
        <div className="grid grid-cols-[9rem_minmax(0,1fr)] border-b border-line text-xs text-muted">
          <div className="p-2">Station</div>
          <div className="relative h-8">
            {hours.map((h) => <span key={h} className="absolute top-2 -translate-x-1/2" style={{ left: pct(h) }}>{h % 1440 === 0 ? '12am' : h < 720 ? `${h / 60}am` : h === 720 ? '12pm' : `${h / 60 - 12}pm`}</span>)}
          </div>
        </div>
        {cal.stations.map((s) => {
          const blocks = cal.bookings.filter((b) => b.stationId === s.id && dayOf(b.startAt) <= date && dayOf(b.endAt) >= date);
          return (
            <div key={s.id} className="grid grid-cols-[9rem_minmax(0,1fr)] border-b border-line/60 last:border-b-0">
              <div className="p-2 text-sm"><span className="block font-semibold">{s.name}</span><span className="text-xs text-muted">{s.code}{s.status !== 'ACTIVE' ? ` · ${s.status.toLowerCase()}` : ''}</span></div>
              <div className="relative h-14">
                {hours.map((h) => <span key={h} className="absolute inset-y-0 border-l border-white/5" style={{ left: pct(h) }} aria-hidden />)}
                {today && nowMin >= range.start && nowMin <= range.end && <span className="absolute inset-y-0 z-10 w-0.5 bg-red-400" style={{ left: pct(nowMin) }} aria-hidden />}
                {blocks.map((b) => {
                  const st = Math.max(range.start, dayOf(b.startAt) < date ? range.start : minuteOf(b.startAt));
                  const en = Math.min(range.end, dayOf(b.endAt) > date ? range.end : minuteOf(b.endAt) || 1440);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => onOpen(b.id)}
                      className={`absolute inset-y-1.5 overflow-hidden rounded-lg border px-2 text-left text-xs ${STATUS_STYLE[b.status] ?? 'border-line bg-card'}`}
                      style={{ left: pct(st), width: `calc(${((en - st) / span) * 100}% - 2px)` }}
                      title={`${b.bookingNumber} · ${clock(b.startAt)}–${clock(b.endAt)} · ${b.customerName ?? ''}`}
                    >
                      <span className="block truncate font-semibold">{b.customerName ?? b.bookingNumber}</span>
                      <span className="block truncate opacity-80">{clock(b.startAt)}–{clock(b.endAt)}{b.source === 'POS' ? ' · walk-in' : ''}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekView({ cal, from, onOpen }: { cal: Cal; from: string; onOpen: (id: string) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  return (
    <div className="overflow-x-auto rounded-2xl border border-line">
      <table className="w-full min-w-[60rem] table-fixed text-xs">
        <thead>
          <tr className="border-b border-line text-left text-muted">
            <th className="w-36 p-2">Station</th>
            {days.map((d) => <th key={d} className="p-2 font-medium">{new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</th>)}
          </tr>
        </thead>
        <tbody>
          {cal.stations.map((s) => (
            <tr key={s.id} className="border-b border-line/60 align-top last:border-b-0">
              <th scope="row" className="p-2 text-left text-sm font-semibold">{s.name}</th>
              {days.map((d) => {
                const list = cal.bookings.filter((b) => b.stationId === s.id && dayOf(b.startAt) === d);
                return (
                  <td key={d} className="space-y-1 p-1.5">
                    {list.map((b) => (
                      <button key={b.id} type="button" onClick={() => onOpen(b.id)} className={`block w-full truncate rounded-md border px-1.5 py-1 text-left ${STATUS_STYLE[b.status] ?? 'border-line'}`}>
                        {clock(b.startAt)} {b.customerName ?? b.bookingNumber}
                      </button>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

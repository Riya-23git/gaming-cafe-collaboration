import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { ArrowUpRight, CalendarCheck, CalendarPlus, Download, Gamepad2, IndianRupee, Monitor, Play, Plus, ScrollText, TicketPercent, TrendingDown, TrendingUp, UserPlus, Wallet, type LucideIcon, CalendarDays, Coffee, Star, Trophy } from 'lucide-react';
import { Alert, cn } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText, Loading } from '../components/kit.js';
import { useLiveQueries } from '../services/live.js';
import { LiveSessionsPanel } from '../components/live-sessions.js';
import { useAuth } from '../context/auth.js';
import { BOOKING_STATUS_LABEL, EmptyState, fmtDate, localDate, money, shiftDate } from '../components/admin-ui.js';

interface BookingRow { id: string; bookingNumber: string; status: string; source: string; startAt: string; endAt?: string; createdAt?: string; durationMinutes?: number; customerName: string | null; customerPhone?: string | null; station: string; total: string; paid: string; outstanding: string; paymentStatus: string }
interface Trend { collected: string; refunded: string; net: string }
interface Overview {
  range: { from: string; to: string; today: string; timezone: string };
  finance: boolean;
  cards: {
    bookings: number; confirmedBookings: number; onlineBookings: number; officeBookings: number; walkInBookings: number; cancelled: number; noShows: number;
    activeSessions: number; availableStations: number; totalStations: number;
    pendingPayments: { count: number; amount: string };
    revenue: { collected: string; refunded: string; net: string; transactions: number } | null;
    advanceCollected: { amount: string; count: number } | null;
    staffAttendance: { present: number; checkedIn: number; late: number; total: number };
  };
  stations: { counts: Record<'total' | 'available' | 'reserved' | 'inUse' | 'maintenance' | 'offline', number>; branches: Array<{ branch: { id: string; name: string }; stations: Array<{ id: string; name: string; consoleType: string; state: string; session: { customerName: string | null; scheduledEndAt: string; remainingSeconds: number; bookingId: string } | null; reservation: { startAt: string; customerName: string | null } | null }> }> };
  timeline: BookingRow[];
  recentBookings: BookingRow[];
  upcoming: BookingRow[];
  pendingCollection: BookingRow[];
  pendingCollectionTotal: { count: number; amount: string };
  recentPayments: Array<{ id: string; method: string; amount: string; capturedAt: string; bookingNumber: string | null; bookingId: string | null; orderNumber: string | null; customer: string | null; reference: string | null; collectedBy: string }> | null;
  sources: Array<{ source: string; bookings: number; value: string; collected: string | null }>;
  byMethod: Array<{ method: string; amount: string; count: number }> | null;
  trends: { daily: Array<{ date: string } & Trend>; weekly: Array<{ week: string } & Trend>; monthly: Array<{ month: string } & Trend> } | null;
  staffActivity: Array<{ staffId: string; name: string; role: string; actions: number; collections: number | null; collected: string | null; attendance: { status: string; checkedIn: boolean; clockInAt: string | null; clockOutAt: string | null; lateMinutes: number } | null }>;
  lowStockItems: number;
}

/* ============================================================ Home (design: "Home – dashboard") ============================ */

interface ListRow { id: string; bookingNumber: string; status: string; startAt: string; endAt: string; durationMinutes: number; total: string; customerName: string | null; station: { name: string; code: string } }
interface Page<T> { data: T; meta: { total: number } }

const LIVE = new Set(['HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED']);
const WAITING = new Set(['HELD', 'PENDING_PAYMENT', 'CONFIRMED']);
const SHORT: Record<string, string> = { PS4: 'PS4', PS5: 'PS5', PS5_PRO: 'PS5 Pro', PC: 'PC', VR: 'VR', RACING_SIM: 'Sim' };
const dayOf = (iso: string) => localDate(new Date(iso));
const pct = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : now > 0 ? 100 : 0);
const compact = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)}Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)}L` : n >= 1e3 ? `₹${(n / 1e3).toFixed(1)}K` : money(n));
const initials = (name: string | null) => (name ?? 'Walk-in').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || 'W';
const length = (m?: number) => (!m ? '—' : m % 60 ? (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`) : `${m / 60} h`);
const time12 = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, (x) => ` ${x.trim().toUpperCase()}`);
const time24 = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
const ORBIT: LucideIcon[] = [Monitor, Gamepad2, Star, CalendarDays, Coffee, Trophy];

/** Every booking in a date range (the list API pages at 100). */
async function fetchRange(from: string, to: string): Promise<ListRow[]> {
  const out: ListRow[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = (await api.getPage<ListRow[]>(`/api/v1/admin/bookings?from=${from}&to=${to}&pageSize=100&page=${page}`)) as unknown as Page<ListRow[]>;
    out.push(...r.data);
    if (out.length >= r.meta.total || !r.data.length) break;
  }
  return out;
}

function TrendPill({ value, light }: { value: number; light?: boolean }) {
  const up = value >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn('dsh-trend', up ? 'is-up' : 'is-down', light && 'is-light')}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      <span>{Math.abs(value) >= 10 ? Math.round(Math.abs(value)) : Math.abs(value).toFixed(1)}%</span>
      <span className="sr-only">{up ? 'up' : 'down'} compared with yesterday</span>
    </span>
  );
}

function Spark({ values, light }: { values: number[]; light?: boolean }) {
  if (values.length < 2 || !values.some((v) => v)) return <span className="dsh-spark" aria-hidden />;
  const max = Math.max(...values, 1);
  const y = (v: number) => 28 - (v / max) * 24;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${y(v)}`).join(' ');
  return (
    <span className={cn('dsh-spark', light && 'is-light')} aria-hidden>
      <svg viewBox="0 0 100 30" preserveAspectRatio="none">
        <polyline points={`0,30 ${pts} 100,30`} className="dsh-spark-fill" />
        <polyline points={pts} className="dsh-spark-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <i className="dsh-spark-dot" style={{ top: `${(y(values[values.length - 1]!) / 30) * 100}%` }} />
    </span>
  );
}

function Kpi({ icon: Icon, label, value, sub, trend, spark, featured, to }: { icon: LucideIcon; label: string; value: string; sub: string; trend?: ReactNode; spark?: number[]; featured?: boolean; to?: string }) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="dsh-kpi-icon"><Icon className="h-5 w-5" aria-hidden /></span>
        {trend}
      </div>
      <p className="dsh-kpi-value">{value}</p>
      <div className="dsh-kpi-foot">
        <div className="min-w-0">
          <p className="dsh-kpi-label">{label}</p>
          <p className="dsh-kpi-sub">{sub}</p>
        </div>
        {spark && <Spark values={spark} light={featured} />}
      </div>
    </>
  );
  return to ? <Link to={to} className={cn('dsh-card dsh-kpi', featured && 'is-featured')}>{body}</Link> : <div className={cn('dsh-card dsh-kpi', featured && 'is-featured')}>{body}</div>;
}

/** Occupancy ring with an icon per console type orbiting it. */
function BusyRing({ busy, total, split }: { busy: number; total: number; split?: string }) {
  const p = total ? Math.round((busy / total) * 100) : 0;
  const r = 70;
  const c = 2 * Math.PI * r;

  return (
    <div className="dsh-ring" role="img" aria-label={`${p}% of stations busy`}>
      <svg viewBox="0 0 180 180" aria-hidden>
        <circle cx="90" cy="90" r="86" className="dsh-ring-orbit" />
        <circle cx="90" cy="90" r={r} className="dsh-ring-track" />
        <circle cx="90" cy="90" r={r - 9} className="dsh-ring-disk" />
        <circle cx="90" cy="90" r={r} className="dsh-ring-bar" strokeDasharray={`${(p / 100) * c} ${c}`} transform="rotate(-90 90 90)" />
      </svg>
      <div className="dsh-ring-label"><span className="dsh-ring-num">{p}%</span><span className="dsh-ring-cap">stations busy</span>{split && <span className="dsh-ring-split">{split}</span>}</div>
      {ORBIT.map((Icon, i) => {
        const a = (-90 + i * 60) * (Math.PI / 180);
        return <span key={i} className="dsh-ring-dot" style={{ left: `${50 + 48 * Math.cos(a)}%`, top: `${50 + 48 * Math.sin(a)}%` }} aria-hidden><Icon className="h-4 w-4" /></span>;
      })}
    </div>
  );
}

function Hero({ d, can }: { d: Overview; can: (p: string) => boolean }) {
  const now = Date.now();
  const all = d.stations.branches.flatMap((b) => b.stations);
  const usable = all.filter((s) => s.state !== 'OFFLINE' && s.state !== 'MAINTENANCE');
  const busy = d.stations.counts.inUse;
  const total = usable.length || d.stations.counts.total;
  const share = total ? busy / total : 0;
  const startingSoon = d.timeline.filter((b) => WAITING.has(b.status) && Date.parse(b.startAt) >= now && Date.parse(b.startAt) <= now + 3_600_000);
  const endingSoon = all.filter((s) => s.session && Date.parse(s.session.scheduledEndAt) - now <= 600_000);
  const next = d.timeline.filter((b) => WAITING.has(b.status) && Date.parse(b.startAt) >= now).sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  const byType = new Map<string, { busy: number; total: number }>();
  for (const s of usable) {
    const t = byType.get(s.consoleType) ?? { busy: 0, total: 0 };
    t.total += 1;
    if (s.state === 'IN_USE') t.busy += 1;
    byType.set(s.consoleType, t);
  }
  const [lead, word, tail] = share >= 0.7 ? ['A', 'full house', 'at the café'] : share >= 0.35 ? ['A', 'busy', 'evening at the café'.replace('evening', partOfDay() === 'morning' ? 'morning' : partOfDay() === 'afternoon' ? 'afternoon' : 'evening')] : busy ? ['A', 'calm', 'stretch at the café'] : ['The café is', 'ready', 'for players'];
  const desc = [
    next ? `Next up: ${next.customerName ?? 'a walk-in'} on ${next.station} at ${time12(next.startAt)}.` : 'No more bookings waiting to start today.',
    endingSoon.length ? `${endingSoon.length} session${endingSoon.length === 1 ? '' : 's'} wrap up in the next 10 minutes.` : 'No sessions are about to end.',
  ].join(' ');
  return (
    <section className="dsh-hero" aria-label="Live now">
      <div className="dsh-hero-main">
        <span className="dsh-live-pill"><span className="dsh-live-dot" aria-hidden /> Live now · {busy} of {total} stations busy</span>
        <h2 className="dsh-hero-title">{lead} <em>{word}</em> {tail}</h2>
        <p className="dsh-hero-desc">{desc}</p>
        <dl className="dsh-hero-stats">
          <div><dt>bookings today</dt><dd>{d.cards.bookings}</dd></div>
          <div><dt>starting next hour</dt><dd>{startingSoon.length}</dd></div>
          <div><dt>ending in 10 min</dt><dd>{endingSoon.length}</dd></div>
        </dl>
        {can('floor:view') && (
          <div className="dsh-hero-actions">
            <Link to="/floor" className="dsh-btn is-white">View stations <ArrowUpRight className="h-4 w-4" aria-hidden /></Link>
            <Link to="/floor" className="dsh-btn is-outline"><Play className="h-4 w-4" aria-hidden /> Start a session</Link>
          </div>
        )}
      </div>
      <div className="dsh-hero-side">
        <BusyRing busy={busy} total={total} split={[...byType].map(([t, v]) => `${SHORT[t] ?? t} ${v.busy}/${v.total}`).join(' · ')} />
      </div>
    </section>
  );
}

function partOfDay() {
  const h = new Date().getHours();
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}

const BAR_TONES = ['is-a', 'is-b', 'is-c'];

function CalendarCard() {
  const today = localDate();
  const [sel, setSel] = useState(today);
  const dow = (new Date(`${sel}T12:00:00`).getDay() + 6) % 7; // Monday = 0
  const monday = shiftDate(sel, -dow);
  const days = Array.from({ length: 7 }, (_, i) => shiftDate(monday, i));
  const week = useQuery({ queryKey: ['bookings', 'dash-week', monday], queryFn: () => fetchRange(monday, days[6]!), refetchInterval: 60_000 });
  const rows = (week.data ?? []).filter((b) => LIVE.has(b.status));
  const count = (day: string) => rows.filter((b) => dayOf(b.startAt) === day).length;
  const list = rows.filter((b) => dayOf(b.startAt) === sel).sort((a, b) => a.startAt.localeCompare(b.startAt));
  const now = Date.now();
  const nextId = list.find((b) => Date.parse(b.startAt) >= now)?.id;
  const shown = nextId ? list.slice(Math.max(0, list.findIndex((b) => b.id === nextId)), Math.max(0, list.findIndex((b) => b.id === nextId)) + 3) : list.slice(0, 3);
  const dt = new Date(`${sel}T12:00:00`);
  return (
    <section className="dsh-card dsh-cal" aria-label="Calendar">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="dsh-cal-day">{String(dt.getDate()).padStart(2, '0')}</span>
          <span>
            <span className="block text-lg font-semibold">{dt.toLocaleDateString('en-IN', { weekday: 'long' })}</span>
            <span className="block text-sm text-muted">{dt.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })} · {list.length} event{list.length === 1 ? '' : 's'}</span>
          </span>
        </div>
        <Link to="/calendar" className="dsh-round" aria-label="Open calendar" title="Open calendar"><CalendarDays className="h-4 w-4" aria-hidden /></Link>
      </div>
      <div className="dsh-week" role="group" aria-label="Pick a day">
        {days.map((day) => {
          const d = new Date(`${day}T12:00:00`);
          const n = count(day);
          return (
            <button key={day} type="button" aria-pressed={day === sel} aria-label={`${d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}, ${n} bookings`} className={cn('dsh-week-day', day === sel && 'is-on', day === today && 'is-today')} onClick={() => setSel(day)}>
              <span className="dsh-week-dow">{d.toLocaleDateString('en-IN', { weekday: 'narrow' })}</span>
              <span className="dsh-week-num">{d.getDate()}</span>
              <span className="dsh-week-dots" aria-hidden>{Array.from({ length: Math.min(n, 3) }, (_, i) => <i key={i} />)}</span>
            </button>
          );
        })}
      </div>
      {week.isPending ? (
        <div className="grid place-items-center py-6"><Loading /></div>
      ) : shown.length ? (
        <ul className="dsh-events">
          {shown.map((b, i) => (
            <li key={b.id}>
              <Link to={`/bookings?open=${b.id}`} className="dsh-event">
                <span className="dsh-event-time">{time24(b.startAt)}</span>
                <span className={cn('dsh-event-bar', BAR_TONES[i % 3])} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{b.customerName ?? 'Walk-in'}</span>
                  <span className="block truncate text-xs text-muted">{b.station.name} · {length(b.durationMinutes)}</span>
                </span>
                {b.id === nextId && <span className="dsh-next">Next</span>}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-6 text-center text-sm text-muted">No bookings on this day.</p>
      )}
    </section>
  );
}

type RevTab = '7d' | 'weeks' | 'months';

function RevenueCard({ d, canBook }: { d: Overview; canBook: boolean }) {
  const [tab, setTab] = useState<RevTab>('7d');
  const t = d.trends!;
  const data = tab === '7d'
    ? t.daily.map((x) => ({ k: x.date, label: x.date === localDate() ? 'Today' : new Date(`${x.date}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short' }), full: fmtDate(x.date), v: Number(x.net) }))
    : tab === 'weeks'
      ? t.weekly.map((x) => ({ k: x.week, label: new Date(`${x.week}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), full: `Week of ${fmtDate(x.week)}`, v: Number(x.net) }))
      : t.monthly.map((x) => ({ k: x.month, label: new Date(`${x.month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'short' }), full: new Date(`${x.month}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }), v: Number(x.net) }));
  const max = Math.max(1, ...data.map((x) => x.v));
  const sum = data.reduce((a, x) => a + x.v, 0);
  const [hover, setHover] = useState<number | null>(null);
  const ticks = [1, 0.5, 0].map((f) => max * f);
  return (
    <section className="dsh-card dsh-rev" aria-label="Revenue">
      <div className="dsh-card-head">
        <div>
          <h2 className="dsh-card-title">Revenue</h2>
          <p className="text-sm text-muted">{money(sum)} collected (net) · {tab === '7d' ? 'last 7 days' : tab === 'weeks' ? 'last 8 weeks' : 'last 6 months'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="dsh-tabs" role="tablist" aria-label="Period">
            {([['7d', '7 days'], ['weeks', '8 weeks'], ['months', '6 months']] as const).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={cn('dsh-tab', tab === k && 'is-on')} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
          {canBook && <Link to="/bookings?new=1" className="dsh-btn is-black"><Plus className="h-4 w-4" aria-hidden /> New booking</Link>}
        </div>
      </div>
      {!data.some((x) => x.v) ? (
        <EmptyState title="No payments in this period" />
      ) : (
        <>
          <div className="dsh-bars" onMouseLeave={() => setHover(null)}>
            <div className="dsh-bars-axis" aria-hidden>{ticks.map((v, i) => <span key={i}>{compact(v)}</span>)}</div>
            <div className="dsh-bars-plot" aria-hidden>
              {ticks.map((_, i) => <i key={i} className="dsh-grid" style={{ top: `${i * 50}%` }} />)}
              {data.map((x, i) => {
                const last = i === data.length - 1;
                return (
                  <div key={x.k} className="dsh-bar-col" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)}>
                    <div className="dsh-bar-slot">
                      {hover !== i && x.v > 0 && <span className="dsh-bar-val" style={{ bottom: `calc(${(x.v / max) * 100}% + 4px)` }}>{compact(x.v)}</span>}
                      {hover === i && <span className="dsh-tip" style={{ bottom: `calc(${(x.v / max) * 100}% + 8px)` }}><b>{money(x.v)}</b>{x.full}</span>}
                      <span className={cn('dsh-bar', last ? 'is-now' : 'is-hatch', hover === i && 'is-hover')} style={{ height: `${Math.max(x.v ? 3 : 0, (x.v / max) * 100)}%` }} />
                    </div>
                    <span className={cn('dsh-bar-label', last && 'is-now')}>{x.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
          <table className="sr-only">
            <caption>Net revenue by period</caption>
            <thead><tr><th>Period</th><th>Net</th></tr></thead>
            <tbody>{data.map((x) => <tr key={x.k}><td>{x.full}</td><td>{money(x.v)}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </section>
  );
}

const DONUT = ['var(--dsh-c1)', 'var(--dsh-c2)', 'var(--dsh-c3)', 'var(--dsh-c4)', 'var(--dsh-c5)'];

function StationDonut({ rows, types }: { rows: ListRow[]; types: Map<string, string> }) {
  const sums = new Map<string, number>();
  for (const b of rows) {
    if (!LIVE.has(b.status)) continue;
    const t = types.get(b.station.name) ?? 'OTHER';
    sums.set(t, (sums.get(t) ?? 0) + Number(b.total));
  }
  let parts = [...sums].sort((a, b) => b[1] - a[1]);
  if (parts.length > 5) parts = [...parts.slice(0, 4), ['OTHER', parts.slice(4).reduce((a, p) => a + p[1], 0)]];
  const total = parts.reduce((a, p) => a + p[1], 0);
  const r = 58;
  const c = 2 * Math.PI * r;
  let acc = 0;
  return (
    <section className="dsh-card dsh-donut" aria-label="Revenue by station">
      <div className="dsh-card-head">
        <div>
          <h2 className="dsh-card-title">Revenue by station</h2>
          <p className="text-sm text-muted">Booking value · last 7 days</p>
        </div>
      </div>
      {!total ? (
        <EmptyState title="No bookings in the last 7 days" />
      ) : (
        <div className="dsh-donut-body">
          <div className="dsh-donut-chart">
            <svg viewBox="0 0 160 160" aria-hidden>
              {parts.map(([k, v], i) => {
                const len = (v / total) * c;
                const gap = parts.length > 1 ? 3 : 0;
                const el = <circle key={k} cx="80" cy="80" r={r} fill="none" stroke={DONUT[i]} strokeWidth="26" strokeDasharray={`${Math.max(0, len - gap)} ${c}`} strokeDashoffset={-acc} transform="rotate(-90 80 80)" />;
                acc += len;
                return el;
              })}
            </svg>
            <div className="dsh-donut-center"><span className="text-xl font-bold">{compact(total)}</span><span className="text-xs text-muted">total</span></div>
          </div>
          <ul className="dsh-legend">
            {parts.map(([k, v], i) => (
              <li key={k}>
                <span className="dsh-swatch" style={{ background: DONUT[i] }} aria-hidden />
                <span className="flex-1">{k === 'OTHER' ? 'Other' : SHORT[k] ?? k}</span>
                <span className="font-semibold tabular-nums">{Math.round((v / total) * 100)}%</span>
                <span className="dsh-legend-amt">{compact(v)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function StatusPill({ b }: { b: BookingRow }) {
  const [label, tone] = b.paymentStatus === 'PAID' ? ['Paid', 'is-paid']
    : b.paymentStatus === 'PARTIALLY_PAID' ? ['Partially paid', 'is-part']
      : b.status === 'IN_PROGRESS' || b.status === 'CHECKED_IN' ? ['Playing', 'is-play']
        : b.status === 'CONFIRMED' ? ['Confirmed', 'is-conf']
          : [BOOKING_STATUS_LABEL[b.status as keyof typeof BOOKING_STATUS_LABEL] ?? b.status, 'is-wait'];
  return <span className={cn('dsh-status', tone)}>{label}</span>;
}

function TonightTable({ d }: { d: Overview }) {
  const now = Date.now();
  const rows = d.timeline
    .filter((b) => LIVE.has(b.status) && b.status !== 'COMPLETED' && Date.parse(b.endAt ?? b.startAt) >= now)
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .slice(0, 5);
  return (
    <section className="dsh-card dsh-tonight" aria-label="Tonight's bookings">
      <div className="dsh-card-head">
        <div>
          <h2 className="dsh-card-title">{partOfDay() === 'evening' ? "Tonight's" : "Today's"} bookings</h2>
          <p className="text-sm text-muted">Next {rows.length} of {d.cards.bookings} today</p>
        </div>
        <Link to="/bookings" className="dsh-btn is-ghost">See all bookings <ArrowUpRight className="h-4 w-4" aria-hidden /></Link>
      </div>
      {rows.length ? (
        <div className="dsh-table-wrap">
          <table className="dsh-table">
            <thead><tr><th>Customer</th><th>Station</th><th>Time</th><th>Length</th><th className="text-right">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td data-label="Customer">
                    <Link to={`/bookings?open=${b.id}`} className="flex items-center gap-3">
                      <span className="dsh-avatar" aria-hidden>{initials(b.customerName)}</span>
                      <span className="min-w-0"><span className="block truncate font-semibold">{b.customerName ?? 'Walk-in'}</span><span className="block text-xs text-muted">#{b.bookingNumber}</span></span>
                    </Link>
                  </td>
                  <td data-label="Station">{b.station}</td>
                  <td data-label="Time" className="tabular-nums">{time24(b.startAt)}</td>
                  <td data-label="Length">{length(b.durationMinutes)}</td>
                  <td data-label="Amount" className="text-right font-semibold tabular-nums">{money(b.total)}</td>
                  <td data-label="Status"><StatusPill b={b} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState title="Nothing else booked for today" />
      )}
    </section>
  );
}

export function DashboardPage() {
  const { state, can } = useAuth();
  const today = localDate();
  const q = useQuery({ queryKey: ['dashboard-overview', today, today], queryFn: () => api.get<Overview>(`/api/v1/admin/dashboard/overview?from=${today}&to=${today}`), refetchInterval: 60_000 });
  useLiveQueries(['booking', 'session', 'payment', 'order', 'floor'], [['dashboard-overview'], ['bookings']]);
  const from7 = shiftDate(today, -7);
  const recent = useQuery({ queryKey: ['bookings', 'dash-recent', from7, today], queryFn: () => fetchRange(from7, today), refetchInterval: 120_000, enabled: can('booking:view') });
  const tenant = state.status === 'signedIn' ? state.profile.tenant.name : '';
  const d = q.data;
  const now = Date.now();
  const attention = d ? d.cards.pendingPayments.count + d.lowStockItems + d.stations.branches.flatMap((b) => b.stations).filter((s) => s.session && Date.parse(s.session.scheduledEndAt) - now <= 600_000).length : 0;
  const longDate = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <section aria-label="Dashboard" className="dsh">
      <header className="dsh-head">
        <div className="min-w-0">
          <h1 className="dsh-title">Good {partOfDay()}, {tenant}</h1>
          <p className="dsh-sub">{longDate}{d ? ` · ${attention ? `${attention} thing${attention === 1 ? '' : 's'} need${attention === 1 ? 's' : ''} your attention` : 'all caught up'}` : ''}</p>
        </div>
        <div className="dsh-head-actions">
          {can('audit:view') && <Link to="/audit" className="dsh-btn is-white"><ScrollText className="h-4 w-4" aria-hidden /> Activity log</Link>}
          {can('booking:manage') && <Link to="/bookings?new=1" className="dsh-btn is-black"><Plus className="h-4 w-4" aria-hidden /> New booking</Link>}
        </div>
      </header>

      {q.isPending ? (
        <div className="grid place-items-center py-20"><Loading /></div>
      ) : q.error ? (
        <Alert>{errText(q.error)} <button type="button" className="underline" onClick={() => void q.refetch()}>Try again</button></Alert>
      ) : d ? (
        <Home d={d} rows={recent.data ?? []} can={can} />
      ) : null}

    </section>
  );
}

function Home({ d, rows, can }: { d: Overview; rows: ListRow[]; can: (p: string) => boolean }) {
  const today = localDate();
  const yesterday = shiftDate(today, -1);
  const live = rows.filter((b) => LIVE.has(b.status));
  const perDay = Array.from({ length: 7 }, (_, i) => shiftDate(today, i - 6)).map((day) => live.filter((b) => dayOf(b.startAt) === day).length);
  const yCount = live.filter((b) => dayOf(b.startAt) === yesterday).length;
  const daily = d.trends?.daily ?? [];
  const revToday = Number(d.cards.revenue?.net ?? 0);
  const revYesterday = Number(daily.find((x) => x.date === yesterday)?.net ?? 0);
  const all = d.stations.branches.flatMap((b) => b.stations);
  const types = new Map(all.map((s) => [s.name, s.consoleType]));
  const sessionsByType = new Map<string, number>();
  for (const s of all) if (s.state === 'IN_USE') sessionsByType.set(s.consoleType, (sessionsByType.get(s.consoleType) ?? 0) + 1);
  const busyShare = d.stations.counts.total ? (d.stations.counts.inUse / d.stations.counts.total) * 100 : 0;
  const free = d.stations.counts.available;
  const due = d.cards.pendingPayments.count;
  const actions: Array<{ to: string; label: string; hint: string; icon: LucideIcon; ok: boolean }> = [
    { to: '/bookings?new=1', label: 'New booking', hint: 'Office or walk-in', icon: CalendarPlus, ok: can('booking:manage') },
    { to: '/floor', label: 'Start a session', hint: `${free} station${free === 1 ? '' : 's'} free now`, icon: Play, ok: can('floor:view') },
    { to: '/payments?tab=pending', label: 'Collect payment', hint: due ? `${due} with balance due` : 'Nothing due', icon: Wallet, ok: can('booking:view') },
    { to: '/customers', label: 'Add a customer', hint: 'Walk-in or member', icon: UserPlus, ok: can('customer:view') },
    { to: '/coupons', label: 'Create a coupon', hint: 'Offers & discounts', icon: TicketPercent, ok: can('pricing:manage') },
    { to: '/collections', label: 'Export report', hint: 'CSV for any dates', icon: Download, ok: d.finance },
  ];

  return (
    <>
      <div className="dsh-top">
        <Hero d={d} can={can} />
        {can('booking:view') && <CalendarCard />}
      </div>

      <div className="dsh-kpis">
        <Kpi icon={CalendarCheck} label="Bookings today" value={String(d.cards.bookings)} sub={`${d.cards.onlineBookings} online · ${d.cards.officeBookings + d.cards.walkInBookings} at the desk`} trend={<TrendPill value={pct(d.cards.bookings, yCount)} />} spark={perDay} to={can('booking:view') ? '/bookings' : undefined} />
        <Kpi icon={Gamepad2} label="Active sessions" value={String(d.cards.activeSessions)} sub={sessionsByType.size ? [...sessionsByType].map(([t, n]) => `${SHORT[t] ?? t} ${n}`).join(' · ') : 'No one playing right now'} trend={<span className="dsh-trend is-flat">{Math.round(busyShare)}% busy</span>} to={can('floor:view') ? '/sessions' : undefined} />
        {d.cards.revenue && <Kpi featured icon={IndianRupee} label="Revenue today" value={money(d.cards.revenue.net)} sub="vs yesterday" trend={<TrendPill value={pct(revToday, revYesterday)} light />} spark={daily.map((x) => Number(x.net))} to="/collections" />}
        <Kpi icon={Wallet} label="Payments due" value={money(d.cards.pendingPayments.amount)} sub={`${d.cards.pendingPayments.count} booking${d.cards.pendingPayments.count === 1 ? '' : 's'} with a balance`} trend={d.cards.pendingPayments.count ? <span className="dsh-trend is-down">{d.cards.pendingPayments.count} open</span> : <span className="dsh-trend is-up">Clear</span>} to={can('booking:view') ? '/payments?tab=pending' : undefined} />
      </div>

      <nav className="dsh-actions" aria-label="Quick actions">
        {actions.filter((a) => a.ok).map(({ to, label, hint, icon: Icon }) => (
          <Link key={label} to={to} className="dsh-action">
            <span className="dsh-action-icon"><Icon className="h-4 w-4" aria-hidden /></span>
            <span className="min-w-0"><span className="block">{label}</span><span className="dsh-action-hint">{hint}</span></span>
          </Link>
        ))}
      </nav>

      <div className="dsh-mid">
        {d.finance && d.trends && <RevenueCard d={d} canBook={can('booking:manage')} />}
        {can('booking:view') && <StationDonut rows={rows} types={types} />}
      </div>

      <TonightTable d={d} />

      {can('floor:view') && <LiveSessionsPanel />}
    </>
  );
}

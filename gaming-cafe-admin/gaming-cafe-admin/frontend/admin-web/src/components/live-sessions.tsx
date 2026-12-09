import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BellRing, CheckCircle2, Clock, Gamepad2, Hourglass, Play, PlusCircle, Square, X } from 'lucide-react';
import { Alert, Badge, Button } from '@gcs/ui';
import { api } from '../services/api.js';
import { chime, useLiveQueries, useNow } from '../services/live.js';
import { useAuth } from '../context/auth.js';
import { errText } from './kit.js';
import { EmptyState, fmtTime, money, PaymentStatusBadge, Section, useConfirm, useToast } from './admin-ui.js';
import { QuickCollect } from './ops-kit.js';

/**
 * Live session board for staff: who starts soon, who is playing (HH:MM:SS countdown, the same value the
 * customer sees: both count down to the session end stored on the server, corrected by the server clock),
 * whose time is up, who asked for more time. Plus pop-up alerts (15-minute reminder, time up, extension
 * requested, completed) that stay until someone closes them, so a missed socket event is never a missed alert.
 */

export type SessionPhase = 'UPCOMING' | 'REMINDER_SENT' | 'READY_TO_START' | 'IN_PROGRESS' | 'TIME_UP' | 'EXTENSION_REQUESTED' | 'EXTENSION_APPROVED' | 'COMPLETED' | 'CANCELLED';

export interface LiveSession {
  bookingId: string;
  bookingNumber: string;
  sessionId: string | null;
  phase: SessionPhase;
  bookingStatus: string;
  customerName: string;
  customerPhone?: string | null;
  stationName: string;
  game: string;
  consoleType: string;
  players: number;
  startAt: string;
  endAt: string;
  startedAt: string | null;
  endsAt: string | null;
  paused: boolean;
  remainingSeconds: number | null;
  endedAt: string | null;
  originalMinutes: number;
  extensionMinutes: number;
  totalMinutes: number;
  pendingExtension: { id: string; minutes: number; amount: string; requestedAt: string } | null;
  extensions: Array<{ id: string; minutes: number; amount: string; status: string; requestedAt: string; startedAt: string | null }>;
  total: string;
  paid: string;
  due: string;
  finalAmount: string | null;
  paymentStatus: string;
  canStart: boolean;
  canStartExtension: boolean;
}

export interface SessionAlertRow {
  id: string;
  kind: 'REMINDER' | 'STARTED' | 'TIME_UP' | 'EXTENSION_REQUESTED' | 'EXTENSION_STARTED' | 'COMPLETED';
  title: string;
  body: string;
  bookingId: string;
  sessionId: string | null;
  createdAt: string;
  data: {
    bookingNumber?: string; customerName?: string; stationName?: string; game?: string; players?: number; startAt?: string; endsAt?: string | null; startedAt?: string | null; endedAt?: string | null;
    originalMinutes?: number; extensionMinutes?: number; minutes?: number; amount?: string; total?: string; due?: string; finalAmount?: string; paymentStatus?: string; playedMinutes?: number | null;
  } | null;
}

interface Board { serverTime: string; sessions: LiveSession[]; alerts: SessionAlertRow[]; offsetMs: number }

export const PHASE: Record<SessionPhase, { label: string; tone: 'muted' | 'success' | 'warning' | 'danger' | 'brand' }> = {
  UPCOMING: { label: 'Upcoming', tone: 'muted' },
  REMINDER_SENT: { label: 'Reminder sent', tone: 'brand' },
  READY_TO_START: { label: 'Ready to start', tone: 'warning' },
  IN_PROGRESS: { label: 'In progress', tone: 'success' },
  TIME_UP: { label: 'Time up', tone: 'danger' },
  EXTENSION_REQUESTED: { label: 'Extension requested', tone: 'warning' },
  EXTENSION_APPROVED: { label: 'Extended · in progress', tone: 'success' },
  COMPLETED: { label: 'Completed', tone: 'muted' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
};
export const PhaseBadge = ({ phase }: { phase: SessionPhase }) => <Badge tone={PHASE[phase].tone}>{PHASE[phase].label}</Badge>;

export const hms = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};
const mins = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** The board, with the server-clock offset measured on each fetch. Refetches exactly when a countdown ends. */
export function useLiveBoard(enabled = true) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['live-sessions'],
    enabled,
    queryFn: async (): Promise<Board> => {
      const t0 = Date.now();
      const r = await api.get<Omit<Board, 'offsetMs'>>('/api/v1/admin/live-sessions');
      return { ...r, offsetMs: Date.parse(r.serverTime) - Math.round((t0 + Date.now()) / 2) };
    },
    refetchInterval: 30_000,
  });
  useLiveQueries(enabled ? ['session', 'booking', 'session-alert', 'payment'] : [], [['live-sessions']]);
  // Wake up when the next countdown reaches zero or the next 15-minute reminder is due, so the server records it now.
  useEffect(() => {
    const d = q.data;
    if (!d) return;
    const serverNow = Date.now() + d.offsetMs;
    const moments = d.sessions.flatMap((s) => [
      s.endsAt && !s.paused ? Date.parse(s.endsAt) : NaN,
      s.phase === 'UPCOMING' ? Date.parse(s.startAt) - 15 * 60_000 : NaN,
    ]).filter((t) => Number.isFinite(t) && t > serverNow);
    if (!moments.length) return;
    const wait = Math.min(...moments) - serverNow + 1200;
    if (wait > 2_147_000_000) return;
    const t = setTimeout(() => void qc.invalidateQueries({ queryKey: ['live-sessions'] }), wait);
    return () => clearTimeout(t);
  }, [q.data, qc]);
  return q;
}

function Countdown({ s, offsetMs }: { s: LiveSession; offsetMs: number }) {
  const now = useNow(offsetMs);
  if (!s.endsAt) return null;
  const left = s.paused ? (s.remainingSeconds ?? 0) : Math.max(0, (Date.parse(s.endsAt) - now) / 1000);
  const low = left > 0 && left <= 300;
  return (
    <p className={`font-mono text-3xl font-bold tabular-nums tracking-wider ${left <= 0 ? 'text-red-300' : low ? 'text-amber-300' : 'text-ink'}`} aria-label={`${hms(left)} left`} role="timer">
      {hms(left)}
      {s.paused && <span className="ml-2 align-middle text-xs font-normal text-muted">paused</span>}
    </p>
  );
}

function StartsIn({ at, offsetMs }: { at: string; offsetMs: number }) {
  const now = useNow(offsetMs);
  const left = (Date.parse(at) - now) / 1000;
  return <p className="font-mono text-xl tabular-nums text-muted">{left > 0 ? `Starts in ${hms(left)}` : 'Start time reached'}</p>;
}

function useSessionActions() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const refresh = () => {
    for (const k of [['live-sessions'], ['dashboard-overview'], ['floor']]) void qc.invalidateQueries({ queryKey: k });
  };
  const act = useMutation({
    mutationFn: async ({ kind, s }: { kind: 'start' | 'start-extension' | 'end' | 'cancel-extension'; s: LiveSession }) => {
      if (kind === 'start') return api.post(`/api/v1/admin/bookings/${s.bookingId}/start`, {});
      if (kind === 'start-extension') return api.post(`/api/v1/admin/sessions/${s.sessionId}/start-extension`, {});
      if (kind === 'cancel-extension') {
        const c = await confirm({ title: `Cancel ${mins(s.pendingExtension?.minutes ?? 0)} extra time?`, body: `${money(s.pendingExtension?.amount)} comes off ${s.customerName}'s bill and the reserved time is released.`, confirmLabel: 'Cancel extension', reason: { label: 'Reason', placeholder: 'e.g. Customer changed their mind' } });
        if (!c.ok) return null;
        return api.post(`/api/v1/admin/sessions/${s.sessionId}/extensions/cancel`, { reason: c.reason });
      }
      const p = await api.get<{ overtimeMinutes: number; overtimeAmount: string; earlyMinutes: number; total: string }>(`/api/v1/admin/sessions/${s.sessionId}/end-preview`);
      const c = await confirm({
        title: `End ${s.customerName}'s session?`,
        body: <>{s.stationName} · bill {money(p.total)}{p.overtimeMinutes ? <> (includes {p.overtimeMinutes} min overtime, {money(p.overtimeAmount)})</> : null}{p.earlyMinutes ? <> · ending {p.earlyMinutes} min early</> : null}.</>,
        confirmLabel: 'End session',
      });
      if (!c.ok) return null;
      return api.post(`/api/v1/admin/sessions/${s.sessionId}/end`, { waiveOvertime: false });
    },
    onSuccess: (r, { kind, s }) => {
      if (r === null) return;
      const note = (r as { note?: string | null } | undefined)?.note;
      const title = kind === 'start' ? `Session started · ${s.stationName}` : kind === 'start-extension' ? `Extra ${mins(s.pendingExtension?.minutes ?? 0)} started · ${s.stationName}` : kind === 'end' ? `Session ended · ${s.customerName}` : 'Extension cancelled';
      toast({ title, body: note ?? `${s.customerName} · ${s.bookingNumber}`, tone: note ? 'warning' : 'success' });
      refresh();
    },
    onError: (e) => {
      toast({ title: 'Could not do that', body: errText(e), tone: 'danger', ms: 9000 });
      refresh();
    },
  });
  return act;
}

function SessionCard({ s, offsetMs }: { s: LiveSession; offsetMs: number }) {
  const { can } = useAuth();
  const act = useSessionActions();
  const operate = can('session:operate');
  const busy = act.isPending && act.variables?.s.bookingId === s.bookingId;
  const running = s.phase === 'IN_PROGRESS' || s.phase === 'EXTENSION_APPROVED' || s.phase === 'TIME_UP' || s.phase === 'EXTENSION_REQUESTED';
  const ring = s.phase === 'TIME_UP' ? 'border-red-400/60' : s.phase === 'EXTENSION_REQUESTED' || s.phase === 'READY_TO_START' ? 'border-amber-400/60' : 'border-line';
  return (
    <article className={`flex flex-col gap-3 rounded-2xl border bg-card p-4 ${ring}`} aria-label={`${s.customerName} on ${s.stationName}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-semibold">{s.customerName}</p>
          <p className="truncate text-xs text-muted">{s.bookingNumber}{s.customerPhone ? ` · ${s.customerPhone}` : ''}</p>
        </div>
        <PhaseBadge phase={s.phase} />
      </div>
      <div className="flex items-center gap-2 text-sm">
        <Gamepad2 className="h-4 w-4 shrink-0 text-brand-2" aria-hidden />
        <span className="truncate">{s.stationName}{s.game !== s.stationName ? ` · ${s.game}` : ''} · {s.players}P</span>
      </div>
      {running ? <Countdown s={s} offsetMs={offsetMs} /> : s.phase === 'COMPLETED' ? null : <StartsIn at={s.startAt} offsetMs={offsetMs} />}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">{s.startedAt ? 'Started' : 'Booked for'}</dt>
        <dd className="text-right">{fmtTime(s.startedAt ?? s.startAt)}</dd>
        {s.endsAt && <><dt className="text-muted">Ends</dt><dd className="text-right">{fmtTime(s.endsAt)}</dd></>}
        {s.endedAt && <><dt className="text-muted">Ended</dt><dd className="text-right">{fmtTime(s.endedAt)}</dd></>}
        <dt className="text-muted">Duration</dt>
        <dd className="text-right">{mins(s.originalMinutes)}{s.extensionMinutes ? ` + ${mins(s.extensionMinutes)}` : ''}</dd>
        <dt className="text-muted">{s.phase === 'COMPLETED' ? 'Final amount' : 'Bill'}</dt>
        <dd className="text-right font-semibold">{money(s.finalAmount ?? s.total)}</dd>
        <dt className="text-muted">Payment</dt>
        <dd className="text-right"><PaymentStatusBadge status={s.paymentStatus} /></dd>
      </dl>
      {s.pendingExtension && (
        <p className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-2.5 text-sm text-amber-100">
          Asked for {mins(s.pendingExtension.minutes)} more · {money(s.pendingExtension.amount)} added to the bill. Press START SESSION to continue.
        </p>
      )}
      {s.phase === 'TIME_UP' && <p className="text-sm text-red-200">Time is up. Waiting for the customer to end or continue.</p>}
      {operate && (
        <div className="mt-auto flex flex-wrap gap-2">
          {s.canStart && (
            <Button size="sm" disabled={busy} onClick={() => act.mutate({ kind: 'start', s })}><Play className="h-4 w-4" aria-hidden /> START SESSION</Button>
          )}
          {s.canStartExtension && (
            <Button size="sm" disabled={busy} onClick={() => act.mutate({ kind: 'start-extension', s })}><Play className="h-4 w-4" aria-hidden /> START SESSION</Button>
          )}
          {s.pendingExtension && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => act.mutate({ kind: 'cancel-extension', s })}>Cancel extension</Button>
          )}
          {s.sessionId && running && !s.pendingExtension && (
            <Button size="sm" variant={s.phase === 'TIME_UP' ? 'danger' : 'glass'} disabled={busy} onClick={() => act.mutate({ kind: 'end', s })}><Square className="h-4 w-4" aria-hidden /> End session</Button>
          )}
        </div>
      )}
      {s.phase === 'COMPLETED' && Number(s.due) > 0 && can('pos:operate') && (
        <QuickCollect bookingId={s.bookingId} due={s.due} label={`${s.bookingNumber} · ${s.customerName}`} />
      )}
    </article>
  );
}

/** Dashboard panel: the live board. */
export function LiveSessionsPanel() {
  const q = useLiveBoard();
  const sessions = q.data?.sessions.filter((s) => s.phase !== 'CANCELLED') ?? [];
  return (
    <Section title="Live sessions" actions={<Link to="/floor" className="text-sm text-cyan-300 underline">Open floor</Link>} className="mt-6">
      {q.isPending ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : q.error ? (
        <Alert>{errText(q.error)}</Alert>
      ) : !sessions.length ? (
        <EmptyState title="No sessions right now">Bookings starting within the next hour and running sessions show here with a live timer.</EmptyState>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {sessions.map((s) => <SessionCard key={s.bookingId} s={s} offsetMs={q.data!.offsetMs} />)}
        </div>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ pop-ups ---------------------------------------- */

const ALERT_STYLE: Record<SessionAlertRow['kind'], { icon: typeof BellRing; ring: string; title: string }> = {
  REMINDER: { icon: BellRing, ring: 'border-cyan-400/60', title: 'text-cyan-200' },
  STARTED: { icon: Play, ring: 'border-emerald-400/60', title: 'text-emerald-200' },
  TIME_UP: { icon: Hourglass, ring: 'border-red-400/60', title: 'text-red-200' },
  EXTENSION_REQUESTED: { icon: PlusCircle, ring: 'border-amber-400/60', title: 'text-amber-200' },
  EXTENSION_STARTED: { icon: Clock, ring: 'border-emerald-400/60', title: 'text-emerald-200' },
  COMPLETED: { icon: CheckCircle2, ring: 'border-emerald-400/60', title: 'text-emerald-200' },
};

/** Global pop-ups for staff (mounted in the layout): stay until closed, with START SESSION where it applies. */
export function SessionAlertCenter() {
  const { can } = useAuth();
  const enabled = can('floor:view');
  const q = useLiveBoard(enabled);
  const qc = useQueryClient();
  const act = useSessionActions();
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const seenIds = useRef<Set<string> | null>(null);
  const alerts = (q.data?.alerts ?? []).filter((a) => !hidden.has(a.id) && a.kind !== 'STARTED' && a.kind !== 'EXTENSION_STARTED');
  // Chime for alerts that arrive while the page is open (not for the ones already waiting at load).
  useEffect(() => {
    if (!q.data) return;
    const ids = new Set(q.data.alerts.map((a) => a.id));
    if (seenIds.current && [...ids].some((id) => !seenIds.current!.has(id))) chime();
    seenIds.current = ids;
  }, [q.data]);
  if (!enabled || !alerts.length) return null;
  const close = (id: string) => {
    setHidden((h) => new Set(h).add(id));
    void api.post(`/api/v1/admin/session-alerts/${id}/seen`, {}).finally(() => void qc.invalidateQueries({ queryKey: ['live-sessions'] }));
  };
  const sessionOf = (a: SessionAlertRow) => q.data?.sessions.find((s) => s.bookingId === a.bookingId);
  return (
    <div className="fixed bottom-4 left-1/2 z-50 w-[min(94vw,26rem)] -translate-x-1/2 space-y-2 sm:left-auto sm:right-4 sm:translate-x-0" role="region" aria-label="Session pop-ups" aria-live="assertive">
      {alerts.slice(0, 3).map((a) => {
        const st = ALERT_STYLE[a.kind];
        const Icon = st.icon;
        const s = sessionOf(a);
        const d = a.data ?? {};
        return (
          <div key={a.id} className={`rounded-2xl border bg-card/95 p-4 shadow-2xl backdrop-blur ${st.ring}`} role="alertdialog" aria-label={a.title}>
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10"><Icon className={`h-5 w-5 ${st.title}`} aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <p className={`font-heading text-base font-bold ${st.title}`}>{a.title}</p>
                <p className="mt-0.5 text-sm text-ink/85">{a.body}</p>
              </div>
              <button type="button" className="rounded-lg p-1 text-muted hover:text-ink" aria-label="Close" onClick={() => close(a.id)}><X className="h-4 w-4" aria-hidden /></button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 rounded-xl bg-white/5 p-3 text-xs">
              <dt className="text-muted">Customer</dt><dd className="text-right">{d.customerName}</dd>
              <dt className="text-muted">Station</dt><dd className="text-right">{d.stationName}{d.game && d.game !== d.stationName ? ` · ${d.game}` : ''}</dd>
              {a.kind === 'REMINDER' && <><dt className="text-muted">Starts</dt><dd className="text-right">{fmtTime(d.startAt)}</dd><dt className="text-muted">Duration</dt><dd className="text-right">{mins(d.originalMinutes ?? 0)}</dd></>}
              {a.kind === 'EXTENSION_REQUESTED' && (
                <>
                  <dt className="text-muted">Original</dt><dd className="text-right">{mins(d.originalMinutes ?? 0)}</dd>
                  <dt className="text-muted">Additional</dt><dd className="text-right">{mins(d.minutes ?? 0)}</dd>
                  <dt className="text-muted">Additional amount</dt><dd className="text-right">{money(d.amount)}</dd>
                  <dt className="text-muted">Total amount</dt><dd className="text-right font-semibold">{money(d.total)}</dd>
                </>
              )}
              {a.kind === 'COMPLETED' && (
                <>
                  <dt className="text-muted">Played</dt><dd className="text-right">{mins(d.playedMinutes ?? 0)}{d.extensionMinutes ? ` (incl. ${mins(d.extensionMinutes)} extra)` : ''}</dd>
                  <dt className="text-muted">Final amount</dt><dd className="text-right font-semibold">{money(d.finalAmount)}</dd>
                  <dt className="text-muted">To collect</dt><dd className="text-right">{money(d.due)}</dd>
                </>
              )}
              {d.bookingNumber && <><dt className="text-muted">Booking</dt><dd className="text-right">{d.bookingNumber}</dd></>}
            </dl>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              {s && (s.canStart || s.canStartExtension) && can('session:operate') && (
                <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ kind: s.canStartExtension ? 'start-extension' : 'start', s }, { onSuccess: () => close(a.id) })}>
                  <Play className="h-4 w-4" aria-hidden /> START SESSION
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => close(a.id)}>OK</Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { io, type Socket } from 'socket.io-client';
import { Button, Modal } from '@gcs/ui';
import { api, ApiClientError, onSessionChange } from '../services/api.js';
import { fmtTime, inr } from '../lib/format.js';

/**
 * Live gaming-session companion for a signed-in customer, on every page:
 *  - a small floating timer while a booking starts within the hour or a session is running,
 *  - pop-ups: 15-minute reminder, "session started", "session ended" (END / CONTINUE), extension confirmed,
 *    extended session started, and the completion summary.
 * The countdown target and the server clock come from the API, so it shows the same HH:MM:SS as the cafe's
 * screen and survives refresh, closing the browser and reconnecting. Real-time events (Socket.IO) trigger a
 * refetch; a 30-second poll and a refetch on reconnect / tab focus cover any missed event.
 * Customers can never start a session: only the cafe staff can.
 */

type Phase = 'UPCOMING' | 'REMINDER_SENT' | 'READY_TO_START' | 'IN_PROGRESS' | 'TIME_UP' | 'EXTENSION_REQUESTED' | 'EXTENSION_APPROVED' | 'COMPLETED' | 'CANCELLED';
interface Live {
  bookingId: string;
  bookingNumber: string;
  sessionId: string | null;
  phase: Phase;
  customerName: string;
  stationName: string;
  game: string;
  players: number;
  startAt: string;
  endAt: string;
  startedAt: string | null;
  endsAt: string | null;
  paused: boolean;
  remainingSeconds: number | null;
  originalMinutes: number;
  extensionMinutes: number;
  totalMinutes: number;
  pendingExtension: { id: string; minutes: number; amount: string } | null;
  total: string;
  due: string;
  paymentStatus: string;
  canEnd: boolean;
  canExtend: boolean;
}
type AlertKind = 'REMINDER' | 'STARTED' | 'TIME_UP' | 'EXTENSION_REQUESTED' | 'EXTENSION_STARTED' | 'COMPLETED';
interface Summary {
  bookingNumber: string; customerName: string; stationName: string; game: string; startedAt: string | null; endedAt: string | null; startAt: string;
  originalMinutes: number; extensionMinutes: number; extensionAmount?: string; overtimeMinutes: number; playedMinutes: number | null; total: string; paid: string; due: string; finalAmount: string; paymentStatus: string;
  minutes?: number; amount?: string;
}
interface AlertRow { id: string; kind: AlertKind; title: string; body: string; bookingId: string; sessionId: string | null; data: Summary | null }
interface Snapshot { serverTime: string; sessions: Live[]; alerts: AlertRow[] }
interface Option { minutes: number; amount: string | null; total: string | null; available: boolean; reason: string | null }

const PHASE_LABEL: Record<Phase, string> = {
  UPCOMING: 'Upcoming', REMINDER_SENT: 'Starting soon', READY_TO_START: 'Ready to start', IN_PROGRESS: 'In progress', TIME_UP: 'Time up',
  EXTENSION_REQUESTED: 'Extra time confirmed', EXTENSION_APPROVED: 'Extended · in progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled',
};
const PAY_LABEL: Record<string, string> = { PAID: 'Paid', UNPAID: 'Pay at the counter', PARTIALLY_PAID: 'Part paid', REFUND_PENDING: 'Refund pending', REFUNDED: 'Refunded', PARTIALLY_REFUNDED: 'Part refunded' };
const hms = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};
const mins = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
const errMsg = (e: unknown) => (e instanceof ApiClientError ? e.message : 'Something went wrong. Please try again.');
const running = (p: Phase) => p === 'IN_PROGRESS' || p === 'EXTENSION_APPROVED' || p === 'TIME_UP' || p === 'EXTENSION_REQUESTED';

function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

export function LiveSession({ timeZone }: { timeZone: string }) {
  const [signedIn, setSignedIn] = useState(false);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const offset = useRef(0);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [ended, setEnded] = useState<Summary | null>(null);
  const [confirmed, setConfirmed] = useState<{ minutes: number; amount: string } | null>(null);
  const [choose, setChoose] = useState<Live | null>(null);
  const [mini, setMini] = useState(true);
  // The collapsed timer lives in the navbar (Header renders #ls-nav-slot); without it, it floats as before.
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setNavSlot(document.getElementById('ls-nav-slot')); }, []);
  /** Session whose "time is up" dialog was closed without choosing (reopened from the mini timer). */
  const [snooze, setSnooze] = useState<string | null>(null);
  /** Booking the customer just ended here: its "completed" alert is the summary already on screen. */
  const [endedFor, setEndedFor] = useState<string | null>(null);
  const inflight = useRef(false);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const t0 = Date.now();
      const r = await api.get<Snapshot>('/api/v1/me/live-session');
      offset.current = Date.parse(r.serverTime) - Math.round((t0 + Date.now()) / 2);
      setSnap(r);
    } catch {
      /* signed out or offline: keep the last state; the next poll retries */
    } finally {
      inflight.current = false;
    }
  }, []);

  // Signed-in state (session restored from the refresh cookie, then kept in sync with sign-in / sign-out).
  useEffect(() => {
    void api.refresh().then((s) => setSignedIn(Boolean(s)));
    return onSessionChange((s) => setSignedIn(Boolean(s)));
  }, []);

  // Data + real-time while signed in.
  useEffect(() => {
    if (!signedIn) {
      setSnap(null);
      return;
    }
    void load();
    const poll = setInterval(() => void load(), 30_000);
    const onFocus = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onFocus);
    let socket: Socket | null = io({ path: '/api/v1/realtime', auth: (cb) => cb({ kind: 'customer', token: api.getAccessToken() }), reconnectionDelay: 1000, reconnectionDelayMax: 10_000 });
    const refetch = () => void load();
    socket.on('connect', refetch); // also after every reconnect
    for (const e of ['session', 'booking', 'session-alert', 'payment']) socket.on(e, refetch);
    socket.on('connect_error', () => {
      if (socket && !socket.active) void api.refresh().then((s) => s && setTimeout(() => socket?.connect(), 1000));
    });
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onFocus);
      socket?.disconnect();
      socket = null;
    };
  }, [signedIn, load]);

  // Refetch the moment a countdown reaches zero (the server records "time up" and the pop-up appears at once).
  useEffect(() => {
    if (!snap) return;
    const now = Date.now() + offset.current;
    const next = snap.sessions.flatMap((s) => [s.endsAt && !s.paused ? Date.parse(s.endsAt) : NaN, Date.parse(s.startAt) - 15 * 60_000, Date.parse(s.startAt)]).filter((t) => Number.isFinite(t) && t > now);
    if (!next.length) return;
    const t = setTimeout(() => void load(), Math.min(Math.min(...next) - now + 800, 2_000_000_000));
    return () => clearTimeout(t);
  }, [snap, load]);

  const sessions = snap?.sessions ?? [];
  useTick(sessions.length > 0);
  const serverNow = Date.now() + offset.current;
  const left = (s: Live) => (s.endsAt ? (s.paused ? (s.remainingSeconds ?? 0) : (Date.parse(s.endsAt) - serverNow) / 1000) : null);

  const seen = (id: string) => {
    setHidden((h) => new Set(h).add(id));
    void api.post(`/api/v1/me/session-alerts/${id}/seen`).catch(() => undefined);
  };

  // The completion alert for a session ended from this screen duplicates the summary shown: mark it seen.
  useEffect(() => {
    const dup = snap?.alerts.find((a) => a.kind === 'COMPLETED' && a.bookingId === endedFor && !hidden.has(a.id));
    if (dup) seen(dup.id);
  });

  if (!signedIn || !snap) return null;

  // The "time is up" decision: from the server phase, or locally the second the countdown hits zero.
  const timeUp = sessions.find((s) => s.sessionId && !s.pendingExtension && (s.phase === 'TIME_UP' || ((s.phase === 'IN_PROGRESS' || s.phase === 'EXTENSION_APPROVED') && (left(s) ?? 1) <= 0)));
  const timeUpAlert = timeUp ? snap.alerts.find((a) => a.kind === 'TIME_UP' && a.sessionId === timeUp.sessionId) : undefined;
  // Other pop-ups, oldest first, one at a time. TIME_UP alerts are shown by the decision dialog above.
  const alert = snap.alerts.find((a) => !hidden.has(a.id) && a.kind !== 'TIME_UP' && !(a.kind === 'COMPLETED' && a.bookingId === endedFor));
  const card = sessions.find((s) => running(s.phase)) ?? sessions[0];

  return (
    <>
      {card && (() => {
        const sec = left(card);
        const isUp = card.phase === 'TIME_UP' || (sec !== null && sec <= 0);
        const live = running(card.phase) && !isUp && card.phase !== 'EXTENSION_REQUESTED';
        const tone = isUp ? 'up' : sec !== null && sec <= 300 ? 'low' : live ? 'live' : 'wait';
        const label = isUp ? 'Time up' : live ? 'Playing now' : PHASE_LABEL[card.phase];
        const totalSec = card.totalMinutes * 60;
        const usedPct = sec !== null && totalSec > 0 ? Math.min(100, Math.max(0, ((totalSec - sec) / totalSec) * 100)) : 0;
        const startsIn = Date.parse(card.startAt) - serverNow;
        return mini ? (
          <aside className={`ls-card ls-${tone}`} aria-label="Your gaming session">
            <div className="ls-head">
              <span className="ls-status"><span className="ls-dot" aria-hidden />{label}</span>
              <button type="button" className="ls-hide" onClick={() => setMini(false)} aria-expanded>Hide ▾</button>
            </div>
            <p className="ls-game"><span aria-hidden>🎮</span> <span className="truncate">{card.game}{card.game !== card.stationName ? <span className="ls-station"> · {card.stationName}</span> : null}</span></p>
            {card.endsAt ? (
              <>
                <p className="ls-cap">{isUp ? 'Your time is over' : 'Time left'}</p>
                <p className="ls-timer" role="timer" aria-label="Time left">{hms(sec ?? 0)}</p>
                <div className="ls-bar" role="progressbar" aria-label="Time used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPct)}><span style={{ width: `${usedPct}%` }} /></div>
              </>
            ) : (
              <>
                <p className="ls-cap">{startsIn > 0 ? 'Starts in' : 'Waiting'}</p>
                <p className="ls-timer ls-timer-sm">{startsIn > 0 ? hms(startsIn / 1000) : 'Staff will start it'}</p>
              </>
            )}
            <dl className="ls-facts">
              <div><dt>{card.startedAt ? 'Started' : 'Booked for'}</dt><dd>{fmtTime(card.startedAt ?? card.startAt, timeZone)}</dd></div>
              <div><dt>Ends</dt><dd>{card.endsAt ? fmtTime(card.endsAt, timeZone) : '—'}</dd></div>
              <div><dt>Total</dt><dd>{mins(card.totalMinutes)}</dd></div>
            </dl>
            {card.extensionMinutes > 0 && <p className="ls-note">➕ Includes {mins(card.extensionMinutes)} extra time</p>}
            {card.phase === 'EXTENSION_REQUESTED' && <p className="ls-note ls-note-warn">⏳ Extra time confirmed. Please wait for the staff to start it.</p>}
            {timeUp && timeUp.bookingId === card.bookingId && snooze === timeUp.sessionId && (
              <Button size="sm" className="mt-3 w-full" onClick={() => setSnooze(null)}>Time is up: end or continue</Button>
            )}
          </aside>
        ) : (() => {
          const pill = (
            <button type="button" className={`ls-pill ls-${tone}${navSlot ? ' ls-pill-nav' : ''}`} onClick={() => setMini(true)} aria-expanded={false} aria-label="Show your gaming session">
              <span className="ls-dot" aria-hidden />
              <span>{card.endsAt ? hms(sec ?? 0) : label}</span>
              <span aria-hidden>{navSlot ? '▾' : '▴'}</span>
            </button>
          );
          return navSlot ? createPortal(pill, navSlot) : pill;
        })();
      })()}

      {/* Session ended: END SESSION or CONTINUE SESSION. */}
      {timeUp && snooze !== timeUp.sessionId && !choose && !ended && (
        <Modal open onClose={() => setSnooze(timeUp.sessionId)} title="Your Gaming Session Has Ended!">
          <TimeUpBody s={timeUp} timeZone={timeZone} onEnd={(summary) => { if (timeUpAlert) seen(timeUpAlert.id); setEndedFor(timeUp.bookingId); setEnded(summary); void load(); }} onContinue={() => setChoose(timeUp)} />
        </Modal>
      )}

      {choose && (
        <Modal open onClose={() => setChoose(null)} title="Continue your session">
          <ContinueBody
            s={choose}
            onBack={() => setChoose(null)}
            onDone={(r) => {
              if (timeUpAlert) seen(timeUpAlert.id);
              setChoose(null);
              setConfirmed(r);
              void load();
            }}
          />
        </Modal>
      )}

      {confirmed && (
        <Modal open onClose={() => setConfirmed(null)} title="Additional session time confirmed">
          <p className="text-sm">Additional session time confirmed. Please wait for the admin to start your extended session.</p>
          <dl className="mt-4 grid grid-cols-2 gap-y-1 text-sm">
            <dt className="text-muted">Extra time</dt><dd className="text-right font-semibold">{mins(confirmed.minutes)}</dd>
            <dt className="text-muted">Additional amount</dt><dd className="text-right font-semibold">{inr(confirmed.amount)}</dd>
          </dl>
          <p className="mt-3 text-xs text-muted">Your timer starts again as soon as the staff press start. You will not be charged for the waiting time.</p>
          <Button className="mt-5 w-full" onClick={() => setConfirmed(null)}>OK</Button>
        </Modal>
      )}

      {ended && (
        <Modal open onClose={() => setEnded(null)} title="Gaming Session Completed Successfully!">
          <SummaryBody d={ended} timeZone={timeZone} />
          <Button className="mt-5 w-full" onClick={() => setEnded(null)}>Done</Button>
        </Modal>
      )}

      {alert && !timeUp && !choose && !confirmed && !ended && (
        <Modal open onClose={() => seen(alert.id)} title={alert.title}>
          <AlertBody a={alert} live={sessions.find((s) => s.bookingId === alert.bookingId)} timeZone={timeZone} left={left} />
          <Button className="mt-5 w-full" onClick={() => seen(alert.id)}>{alert.kind === 'REMINDER' ? "I'm getting ready" : 'OK'}</Button>
        </Modal>
      )}
    </>
  );
}

function Row({ k, v, strong }: { k: string; v: React.ReactNode; strong?: boolean }) {
  return (
    <>
      <dt className="text-muted">{k}</dt>
      <dd className={`text-right ${strong ? 'font-semibold' : ''}`}>{v}</dd>
    </>
  );
}

function AlertBody({ a, live, timeZone, left }: { a: AlertRow; live: Live | undefined; timeZone: string; left: (s: Live) => number | null }) {
  const d = a.data;
  if (a.kind === 'COMPLETED' && d) return <SummaryBody d={d} timeZone={timeZone} />;
  return (
    <div>
      {a.kind === 'STARTED' || a.kind === 'EXTENSION_STARTED' ? (
        <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-success/40 bg-success/10 px-3 py-1 text-xs font-bold uppercase tracking-wider text-success">
          <span className="h-2 w-2 animate-pulse rounded-full bg-success" aria-hidden /> Started
        </p>
      ) : null}
      <p className="text-sm">{a.kind === 'REMINDER' ? a.body.split('!')[0] + '!' : a.body}</p>
      {d && (
        <dl className="mt-4 grid grid-cols-2 gap-y-1 text-sm">
          <Row k="Station" v={d.stationName} />
          {d.game !== d.stationName && <Row k="Game" v={d.game} />}
          {a.kind === 'REMINDER' ? <Row k="Start time" v={fmtTime(d.startAt, timeZone)} /> : d.startedAt && <Row k="Start time" v={fmtTime(d.startedAt, timeZone)} />}
          <Row k="Duration" v={a.kind === 'EXTENSION_STARTED' && d.minutes ? `+${mins(d.minutes)}` : mins((live?.totalMinutes ?? d.originalMinutes) || d.originalMinutes)} />
          {live?.endsAt && (a.kind === 'STARTED' || a.kind === 'EXTENSION_STARTED') && <Row k="Remaining time" v={<span className="font-mono tabular-nums">{hms(left(live) ?? 0)}</span>} strong />}
          <Row k="Booking" v={d.bookingNumber} />
        </dl>
      )}
    </div>
  );
}

function SummaryBody({ d, timeZone }: { d: Summary; timeZone: string }) {
  return (
    <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
      <Row k="Customer" v={d.customerName} />
      <Row k="Game" v={d.game} />
      <Row k="Station" v={d.stationName} />
      {d.startedAt && <Row k="Start time" v={fmtTime(d.startedAt, timeZone)} />}
      {d.endedAt && <Row k="End time" v={fmtTime(d.endedAt, timeZone)} />}
      <Row k="Total duration" v={mins(d.playedMinutes ?? d.originalMinutes + d.extensionMinutes)} />
      <Row k="Extra duration" v={d.extensionMinutes || d.overtimeMinutes ? mins(d.extensionMinutes + d.overtimeMinutes) : 'None'} />
      <Row k="Total amount" v={inr(d.total)} />
      <Row k="Payment status" v={PAY_LABEL[d.paymentStatus] ?? d.paymentStatus} />
      <Row k="Final amount" v={inr(d.finalAmount)} strong />
      {Number(d.due) > 0 && <p className="col-span-2 mt-2 rounded-xl border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning">{inr(d.due)} is still to be paid. Please pay at the counter.</p>}
    </dl>
  );
}

function TimeUpBody({ s, timeZone, onEnd, onContinue }: { s: Live; timeZone: string; onEnd: (d: Summary) => void; onContinue: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      onEnd(await api.post<Summary>(`/api/v1/me/sessions/${s.sessionId}/end`));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="text-sm">Your booked time on <strong>{s.stationName}</strong> is over ({mins(s.totalMinutes)} from {s.startedAt ? fmtTime(s.startedAt, timeZone) : fmtTime(s.startAt, timeZone)}). Would you like to finish, or keep playing?</p>
      <p className="mt-3 font-mono text-3xl font-bold tabular-nums text-danger">00:00:00</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-5 grid gap-2 sm:grid-cols-2">
        <Button variant="glass" disabled={busy} onClick={() => void end()}>{busy ? 'Ending…' : 'END SESSION'}</Button>
        <Button disabled={busy || !s.canExtend} onClick={onContinue}>CONTINUE SESSION</Button>
      </div>
      {!s.canExtend && <p className="mt-2 text-xs text-muted">Extra time is not available online right now. Please ask the staff.</p>}
    </div>
  );
}

function ContinueBody({ s, onBack, onDone }: { s: Live; onBack: () => void; onDone: (r: { minutes: number; amount: string }) => void }) {
  const [opts, setOpts] = useState<Option[] | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(`ext-${s.sessionId}-${Date.now()}`);
  useEffect(() => {
    void api.get<{ options: Option[] }>(`/api/v1/me/sessions/${s.sessionId}/extension-options`).then(
      (r) => {
        setOpts(r.options);
        setPick(r.options.find((o) => o.available)?.minutes ?? null);
      },
      (e) => setError(errMsg(e)),
    );
  }, [s.sessionId]);
  const chosen = opts?.find((o) => o.minutes === pick);
  const confirm = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ minutes: number; amount: string }>(`/api/v1/me/sessions/${s.sessionId}/extensions`, { minutes: chosen.minutes }, { 'Idempotency-Key': `${key.current}-${chosen.minutes}` });
      onDone({ minutes: r.minutes, amount: r.amount });
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="text-sm text-muted">Choose how much more time you want. The staff will start it for you.</p>
      {!opts && !error && <p className="mt-4 text-sm text-muted">Checking availability…</p>}
      {opts && (
        <div className="mt-4 grid gap-2" role="radiogroup" aria-label="Additional time">
          {opts.map((o) => (
            <button
              key={o.minutes}
              type="button"
              role="radio"
              aria-checked={pick === o.minutes}
              disabled={!o.available}
              onClick={() => setPick(o.minutes)}
              className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left transition ${pick === o.minutes ? 'border-brand-2 bg-brand/15' : 'border-line hover:border-brand-2/60'} disabled:cursor-not-allowed disabled:opacity-40`}
            >
              <span className="font-semibold">{mins(o.minutes)}</span>
              <span className="text-sm">{o.available && o.amount ? `+ ${inr(o.amount)}` : (o.reason ?? 'Not available')}</span>
            </button>
          ))}
        </div>
      )}
      {chosen?.total && <p className="mt-3 text-sm">New total: <strong>{inr(chosen.total)}</strong> <span className="text-muted">(pay at the counter)</span></p>}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-5 grid gap-2 sm:grid-cols-2">
        <Button variant="ghost" disabled={busy} onClick={onBack}>Back</Button>
        <Button disabled={busy || !chosen?.available} onClick={() => void confirm()}>{busy ? 'Confirming…' : `Confirm${chosen ? ` ${mins(chosen.minutes)}` : ''}`}</Button>
      </div>
    </div>
  );
}

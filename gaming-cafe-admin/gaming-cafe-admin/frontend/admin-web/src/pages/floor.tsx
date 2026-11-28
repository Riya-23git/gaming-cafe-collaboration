import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CircleSlash, Clock, LayoutGrid, Pause, Play, Plus, ScanLine, Square, UtensilsCrossed, Wrench } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Button, Checkbox, Field, Input, Modal, Select, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { errText, PageHeader } from '../components/kit.js';
import { useLiveQueries, useNow } from '../services/live.js';
import { BillPanel, clock, countdown, LiveDot, minutesLabel, rupees } from '../components/ops-kit.js';
import { CONSOLE_LABEL } from '../types.js';

/*
 * Live floor map. Station tiles show the state (available / reserved / in use / maintenance / offline), who is
 * playing, the remaining time (ticking locally against the server clock), what they owe and the next booking.
 * Everything refreshes from Socket.IO events; actions go to the session engine on the API.
 */

type State = 'AVAILABLE' | 'RESERVED' | 'IN_USE' | 'MAINTENANCE' | 'OFFLINE';
interface FloorStation {
  id: string;
  name: string;
  code: string;
  consoleType: string;
  maxPlayers: number;
  floorX: number | null;
  floorY: number | null;
  status: string;
  state: State;
  maintenanceReason: string | null;
  session: null | { id: string; status: 'ACTIVE' | 'PAUSED'; startedAt: string; scheduledEndAt: string; pausedAt: string | null; remainingSeconds: number; overtime: boolean; bookingId: string; bookingNumber: string; walkIn: boolean; customerName: string | null; customerPhone: string | null; players: number; amount: string; balanceDue: string; openOrders: number };
  reservation: null | { id: string; bookingNumber: string; status: string; startAt: string; endAt: string; customerName: string | null; players: number; checkedInAt: string | null };
  next: null | { id: string; bookingNumber: string; startAt: string; customerName: string | null };
}
interface Floor {
  serverTime: string;
  branch: { id: string; name: string };
  branches: Array<{ id: string; name: string }>;
  counts: Record<'total' | 'available' | 'reserved' | 'inUse' | 'maintenance' | 'offline', number>;
  stations: FloorStation[];
  rules: { allowPause: boolean; overtimeGraceMinutes: number };
}

const STATE_STYLE: Record<State, { label: string; ring: string; chip: string }> = {
  AVAILABLE: { label: 'Available', ring: 'border-lime-400/50', chip: 'bg-lime-400/15 text-lime-300' },
  RESERVED: { label: 'Reserved', ring: 'border-cyan-400/50', chip: 'bg-cyan-400/15 text-cyan-300' },
  IN_USE: { label: 'In use', ring: 'border-violet-400/60', chip: 'bg-violet-400/15 text-violet-200' },
  MAINTENANCE: { label: 'Maintenance', ring: 'border-amber-400/50', chip: 'bg-amber-400/15 text-amber-300' },
  OFFLINE: { label: 'Offline', ring: 'border-white/15', chip: 'bg-white/10 text-muted' },
};

function remaining(s: NonNullable<FloorStation['session']>, now: number): number {
  const at = s.status === 'PAUSED' && s.pausedAt ? new Date(s.pausedAt).getTime() : now;
  return Math.floor((new Date(s.scheduledEndAt).getTime() - at) / 1000);
}

export function FloorPage() {
  const { can } = useAuth();
  const [branchId, setBranchId] = useState<string | null>(null);
  const floor = useQuery({ queryKey: ['floor', branchId ?? 'default'], queryFn: () => api.get<Floor>(`/api/v1/admin/floor${branchId ? `?branchId=${branchId}` : ''}`), refetchInterval: 60_000 });
  const connected = useLiveQueries(['floor', 'session', 'booking', 'order', 'payment'], [['floor']], (_e, p) => !p.branchId || !floor.data || p.branchId === floor.data.branch.id);
  const offset = useMemo(() => (floor.data ? new Date(floor.data.serverTime).getTime() - Date.now() : 0), [floor.data]);
  const now = useNow(offset);
  const [open, setOpen] = useState<string | null>(null);
  const [checkIn, setCheckIn] = useState(false);
  const [arrange, setArrange] = useState(false);

  if (floor.isPending) return <Spinner />;
  if (floor.error) return <Alert>{errText(floor.error)}</Alert>;
  const f = floor.data;
  // Stations placed with "Arrange" keep their relative positions (gaps between columns/rows are compressed so the
  // map fits the screen); stations not placed yet are listed underneath.
  const onMap = f.stations.filter((s) => s.floorX !== null && s.floorY !== null);
  const offMap = onMap.length ? f.stations.filter((s) => s.floorX === null || s.floorY === null) : f.stations;
  const xs = [...new Set(onMap.map((s) => s.floorX!))].sort((a, b) => a - b);
  const ys = [...new Set(onMap.map((s) => s.floorY!))].sort((a, b) => a - b);
  const selected = f.stations.find((s) => s.id === open) ?? null;

  return (
    <section aria-labelledby="floor-title">
      <PageHeader
        title="Live floor"
        description={
          <span className="flex flex-wrap items-center gap-3">
            <LiveDot connected={connected} />
            <span>{f.counts.available} available · {f.counts.reserved} reserved · {f.counts.inUse} in use{f.counts.maintenance ? ` · ${f.counts.maintenance} maintenance` : ''}{f.counts.offline ? ` · ${f.counts.offline} offline` : ''}</span>
          </span>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {f.branches.length > 1 && (
              <Select aria-label="Branch" value={f.branch.id} onChange={(e) => setBranchId(e.target.value)}>
                {f.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            )}
            {can('session:operate') && <Button onClick={() => setCheckIn(true)}><ScanLine className="h-4 w-4" aria-hidden /> Check in</Button>}
            {can('pos:operate') && <Link to="/pos" className="inline-flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/5 px-5 text-sm font-semibold hover:bg-white/10"><Plus className="h-4 w-4" aria-hidden /> Walk-in</Link>}
            {can('station:manage') && <Button variant="ghost" onClick={() => setArrange(true)}><LayoutGrid className="h-4 w-4" aria-hidden /> Arrange</Button>}
          </div>
        }
      />
      {!f.stations.length && <p className="text-muted">No stations at this branch yet. Add them under Stations.</p>}
      {onMap.length > 0 && (
        <div className="overflow-x-auto pb-2">
          <ul className="grid gap-3" style={{ gridTemplateColumns: `repeat(${xs.length}, minmax(12rem, 1fr))` }} aria-label="Floor map">
            {onMap.map((s) => (
              <li key={s.id} style={{ gridColumnStart: xs.indexOf(s.floorX!) + 1, gridRowStart: ys.indexOf(s.floorY!) + 1 }}>
                <StationTile s={s} now={now} onOpen={() => setOpen(s.id)} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {onMap.length > 0 && offMap.length > 0 && <h2 className="mb-3 mt-8 text-sm font-semibold uppercase tracking-wider text-muted">Not placed on the map</h2>}
      {offMap.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3" aria-label="Stations">
          {offMap.map((s) => (
            <li key={s.id}>
              <StationTile s={s} now={now} onOpen={() => setOpen(s.id)} />
            </li>
          ))}
        </ul>
      )}
      <Modal open={Boolean(selected)} onClose={() => setOpen(null)} title={selected ? `${selected.name} · ${STATE_STYLE[selected.state].label}` : 'Station'} size="lg">
        {selected && <StationPanel s={selected} now={now} allowPause={f.rules.allowPause} onDone={() => setOpen(null)} />}
      </Modal>
      <CheckInDialog open={checkIn} onClose={() => setCheckIn(false)} />
      {arrange && <ArrangeDialog stations={f.stations} onClose={() => setArrange(false)} />}
    </section>
  );
}

function StationTile({ s, now, onOpen }: { s: FloorStation; now: number; onOpen: () => void }) {
  const st = STATE_STYLE[s.state];
  const left = s.session ? remaining(s.session, now) : 0;
  const total = s.session ? (new Date(s.session.scheduledEndAt).getTime() - new Date(s.session.startedAt).getTime()) / 1000 : 1;
  const pct = s.session ? Math.max(0, Math.min(100, (1 - left / total) * 100)) : 0;
  const over = s.session && left < 0;
  const warn = s.session && left >= 0 && left <= 300;
  return (
    <button type="button" onClick={onOpen} className={`relative flex h-full min-h-40 w-full flex-col rounded-2xl border-2 bg-card p-4 text-left transition hover:-translate-y-0.5 hover:bg-white/[0.04] focus-visible:outline-2 ${over ? 'border-red-400/80' : warn ? 'border-amber-400/70' : st.ring}`}>
      <span className="flex items-start justify-between gap-2">
        <span>
          <span className="block font-heading text-lg font-semibold leading-tight">{s.name}<span className="sr-only">,</span></span>
          <span className="text-xs text-muted">{s.code} · {CONSOLE_LABEL[s.consoleType] ?? s.consoleType}<span className="sr-only">,</span></span>
        </span>
        <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${st.chip}`}>{s.session?.status === 'PAUSED' ? 'Paused' : st.label}</span>
      </span>
      {/* The button's name is its visible text (WCAG 2.5.3); the countdown digits are visual, so say it in words. */}
      {s.session && <span className="sr-only">, {over ? 'overtime' : `${Math.max(0, Math.ceil(left / 60))} minutes left`}, </span>}
      {s.session ? (
        <span className="mt-3 flex flex-1 flex-col">
          <span className="truncate text-sm">{s.session.customerName ?? (s.session.walkIn ? 'Walk-in' : s.session.bookingNumber)}</span>
          <span className={`font-stat text-4xl leading-none tabular-nums ${over ? 'text-red-300' : warn ? 'text-amber-300' : ''}`} aria-hidden>{countdown(left)}</span>
          <span className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" aria-hidden><span className={`block h-full ${over ? 'bg-red-400' : warn ? 'bg-amber-400' : 'bg-violet-400'}`} style={{ width: `${over ? 100 : pct}%` }} /></span>
          <span className="mt-2 flex flex-wrap gap-x-3 text-xs text-muted">
            <span>{clock(s.session.startedAt)}–{clock(s.session.scheduledEndAt)}</span>
            <span className={Number(s.session.balanceDue) > 0 ? 'text-amber-300' : ''}>{Number(s.session.balanceDue) > 0 ? `${rupees(s.session.balanceDue)} due` : 'Paid'}</span>
            {s.session.openOrders > 0 && <span className="inline-flex items-center gap-1"><UtensilsCrossed className="h-3 w-3" aria-hidden />{s.session.openOrders}</span>}
          </span>
        </span>
      ) : s.reservation ? (
        <span className="mt-3 text-sm">
          <span className="block">{s.reservation.customerName ?? s.reservation.bookingNumber}</span>
          <span className="text-muted">{s.reservation.checkedInAt ? 'Checked in · ' : ''}{clock(s.reservation.startAt)}–{clock(s.reservation.endAt)}</span>
        </span>
      ) : s.state === 'MAINTENANCE' || s.state === 'OFFLINE' ? (
        <span className="mt-3 text-sm text-muted">{s.maintenanceReason ?? 'Not available'}</span>
      ) : (
        <span className="mt-3 text-sm text-lime-300">Free now</span>
      )}
      {s.next && <span className="mt-auto pt-2 text-xs text-muted"><Clock className="mr-1 inline h-3 w-3" aria-hidden />Next {clock(s.next.startAt)}{s.next.customerName ? ` · ${s.next.customerName}` : ''}</span>}
    </button>
  );
}

function StationPanel({ s, now, allowPause, onDone }: { s: FloorStation; now: number; allowPause: boolean; onDone: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [view, setView] = useState<'main' | 'extend' | 'end' | 'bill' | 'status'>('main');
  const [minutes, setMinutes] = useState(30);
  const [waive, setWaive] = useState(false);
  const [reason, setReason] = useState('');
  const [newStatus, setNewStatus] = useState<'MAINTENANCE' | 'OFFLINE' | 'ACTIVE'>(s.status === 'ACTIVE' ? 'MAINTENANCE' : 'ACTIVE');
  const done = () => void qc.invalidateQueries({ queryKey: ['floor'] });
  const sid = s.session?.id;

  const start = useMutation({ mutationFn: (bookingId: string) => api.post('/api/v1/admin/check-in', { bookingId, startSession: true }), onSuccess: () => { done(); onDone(); } });
  const pause = useMutation({ mutationFn: () => api.post(`/api/v1/admin/sessions/${sid}/${s.session?.status === 'PAUSED' ? 'resume' : 'pause'}`), onSuccess: done });
  const preview = useQuery({ queryKey: ['extend-preview', sid, minutes], queryFn: () => api.post<{ available: boolean; extraAmount: string; scheduledEndAt: string }>(`/api/v1/admin/sessions/${sid}/extend`, { minutes, preview: true }), enabled: view === 'extend' && Boolean(sid), retry: false });
  const extend = useMutation({ mutationFn: () => api.post(`/api/v1/admin/sessions/${sid}/extend`, { minutes }), onSuccess: () => { done(); setView('main'); } });
  const endPreview = useQuery({ queryKey: ['end-preview', sid], queryFn: () => api.get<{ overtimeMinutes: number; overtimeAmount: string; earlyMinutes: number; total: string }>(`/api/v1/admin/sessions/${sid}/end-preview`), enabled: view === 'end' && Boolean(sid) });
  // Remember whose bill to show: once the session ends, the live floor marks the station free and drops the session.
  const [billFor, setBillFor] = useState<string | null>(null);
  const end = useMutation({ mutationFn: () => api.post<{ bookingId: string }>(`/api/v1/admin/sessions/${sid}/end`, { waiveOvertime: waive, ...(reason ? { reason } : {}) }), onSuccess: (r) => { setBillFor(r.bookingId); setView('bill'); done(); } });
  const status = useMutation({ mutationFn: () => api.put(`/api/v1/admin/stations/${s.id}/status`, { status: newStatus, ...(reason ? { reason } : {}) }), onSuccess: () => { done(); onDone(); } });
  const err = errText(start.error ?? pause.error ?? extend.error ?? end.error ?? status.error ?? preview.error);
  const op = can('session:operate');

  if (view === 'bill' && (billFor ?? s.session)) return <BillPanel target={{ bookingId: billFor ?? s.session!.bookingId }} />;
  return (
    <div className="space-y-4">
      {err && <Alert>{err}</Alert>}
      {s.session && view === 'main' && (
        <>
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{s.session.customerName ?? 'Walk-in'}{s.session.customerPhone ? ` · ${s.session.customerPhone}` : ''} · {s.session.players} player{s.session.players > 1 ? 's' : ''}</p>
              <p className="text-sm text-muted">{s.session.bookingNumber} · started {clock(s.session.startedAt)} · ends {clock(s.session.scheduledEndAt)}</p>
            </div>
            <p className={`font-stat text-5xl tabular-nums ${remaining(s.session, now) < 0 ? 'text-red-300' : ''}`} role="timer" aria-label="Time left">{countdown(remaining(s.session, now))}</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-xl bg-white/[0.03] p-3"><dt className="text-muted">Bill so far</dt><dd className="font-stat text-xl">{rupees(s.session.amount)}</dd></div>
            <div className="rounded-xl bg-white/[0.03] p-3"><dt className="text-muted">Due</dt><dd className={`font-stat text-xl ${Number(s.session.balanceDue) > 0 ? 'text-amber-300' : ''}`}>{rupees(s.session.balanceDue)}</dd></div>
          </dl>
          {s.next && <p className="text-sm text-muted">Next booking on this station: {clock(s.next.startAt)}{s.next.customerName ? ` (${s.next.customerName})` : ''}. Extensions cannot run into it.</p>}
          {op && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setView('extend')}><Plus className="h-4 w-4" aria-hidden /> Extend</Button>
              {allowPause && <Button variant="glass" onClick={() => pause.mutate()} disabled={pause.isPending}>{s.session.status === 'PAUSED' ? <><Play className="h-4 w-4" aria-hidden /> Resume</> : <><Pause className="h-4 w-4" aria-hidden /> Pause</>}</Button>}
              <Button variant="glass" onClick={() => setView('bill')}>Bill & food</Button>
              <Button variant="danger" onClick={() => setView('end')}><Square className="h-4 w-4" aria-hidden /> End session</Button>
            </div>
          )}
        </>
      )}
      {s.session && view === 'extend' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Extend by">
            {[15, 30, 60, 90, 120].map((m) => (
              <button key={m} type="button" role="radio" aria-checked={minutes === m} onClick={() => setMinutes(m)} className={`rounded-full border px-4 py-2 text-sm ${minutes === m ? 'border-violet-400 bg-violet-400/15' : 'border-line'}`}>+{minutesLabel(m)}</button>
            ))}
          </div>
          {preview.isFetching && <Spinner />}
          {preview.data && (preview.data.available ? <p className="text-sm">Ends at <strong>{clock(preview.data.scheduledEndAt)}</strong> · adds <strong>{rupees(preview.data.extraAmount)}</strong> to the bill.</p> : <Alert tone="warning">The station is booked during that time. Try a shorter extension.</Alert>)}
          <div className="flex gap-2">
            <Button onClick={() => extend.mutate()} disabled={extend.isPending || !preview.data?.available}>Extend</Button>
            <Button variant="ghost" onClick={() => setView('main')}>Back</Button>
          </div>
        </div>
      )}
      {s.session && view === 'end' && (
        <div className="space-y-3">
          {endPreview.isPending && <Spinner />}
          {endPreview.data && (
            <>
              {endPreview.data.overtimeMinutes > 0 ? (
                <Alert tone="warning">Played {minutesLabel(endPreview.data.overtimeMinutes)} over time: {rupees(endPreview.data.overtimeAmount)} overtime will be added (billed in 15-minute blocks after the grace period).</Alert>
              ) : (
                <p className="text-sm text-muted">{endPreview.data.earlyMinutes > 0 ? `Ending ${minutesLabel(endPreview.data.earlyMinutes)} early. The station becomes free straight away.` : 'No overtime.'}</p>
              )}
              {endPreview.data.overtimeMinutes > 0 && (
                <>
                  <Checkbox label="Waive the overtime" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
                  {waive && <Field label="Reason (recorded)">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>}
                </>
              )}
            </>
          )}
          <div className="flex gap-2">
            <Button variant="danger" onClick={() => end.mutate()} disabled={end.isPending || !endPreview.data || (waive && reason.trim().length < 3)}>End and open the bill</Button>
            <Button variant="ghost" onClick={() => setView('main')}>Back</Button>
          </div>
        </div>
      )}
      {!s.session && s.reservation && view === 'main' && (
        <div className="space-y-3">
          <p className="text-sm">{s.reservation.bookingNumber} · {s.reservation.customerName ?? 'Customer'} · {s.reservation.players} player{s.reservation.players > 1 ? 's' : ''}</p>
          <p className="text-sm text-muted">{clock(s.reservation.startAt)}–{clock(s.reservation.endAt)} · {s.reservation.checkedInAt ? 'checked in' : 'not checked in yet'}</p>
          {op && <Button onClick={() => start.mutate(s.reservation!.id)} disabled={start.isPending}><Play className="h-4 w-4" aria-hidden /> Check in and start</Button>}
        </div>
      )}
      {!s.session && !s.reservation && s.state === 'AVAILABLE' && view === 'main' && can('pos:operate') && (
        <Button onClick={() => nav(`/pos?station=${s.id}`)}><Plus className="h-4 w-4" aria-hidden /> Start a walk-in here</Button>
      )}
      {!s.session && view === 'main' && op && (
        <button type="button" className="flex items-center gap-2 text-sm text-muted hover:text-ink" onClick={() => setView('status')}>
          {s.status === 'ACTIVE' ? <><Wrench className="h-4 w-4" aria-hidden /> Take out of service</> : <><CircleSlash className="h-4 w-4" aria-hidden /> Put back in service</>}
        </button>
      )}
      {view === 'status' && (
        <div className="space-y-3">
          <Field label="Status">{(ids) => <Select {...ids} value={newStatus} onChange={(e) => setNewStatus(e.target.value as typeof newStatus)}><option value="ACTIVE">In service</option><option value="MAINTENANCE">Maintenance</option><option value="OFFLINE">Offline</option></Select>}</Field>
          {newStatus !== 'ACTIVE' && <Field label="Reason">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. controller broken" />}</Field>}
          <div className="flex gap-2">
            <Button onClick={() => status.mutate()} disabled={status.isPending || (newStatus !== 'ACTIVE' && reason.trim().length < 3)}>Save</Button>
            <Button variant="ghost" onClick={() => setView('main')}>Back</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- check-in (QR) ------------------------------------- */

interface Detector { detect: (s: CanvasImageSource) => Promise<Array<{ rawValue: string }>> }

/** Scan the customer's QR with the device camera (BarcodeDetector where available, jsQR otherwise) or type the booking number. */
export function CheckInDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [startNow, setStartNow] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const busy = useRef(false);
  const submit = useMutation({
    mutationFn: (value: string) => api.post<{ status: string; alreadyRunning: boolean }>('/api/v1/admin/check-in', { code: value, startSession: startNow }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor'] });
      stop();
    },
    onSettled: () => {
      busy.current = false;
    },
  });

  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setScanning(false);
  };
  useEffect(() => {
    if (!open) {
      stop();
      submit.reset();
      setCode('');
    }
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const scan = async () => {
    setCamError(null);
    submit.reset();
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch {
      setCamError('Camera not available. Allow camera access, or type the booking number.');
      return;
    }
    setScanning(true);
    const v = video.current!;
    v.srcObject = stream.current;
    await v.play().catch(() => undefined);
    const Native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    const native = Native ? new Native({ formats: ['qr_code'] }) : null;
    const jsqr = native ? null : (await import('jsqr')).default;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const tick = async () => {
      if (!stream.current) return;
      if (!busy.current && v.videoWidth) {
        let value: string | null = null;
        if (native) value = (await native.detect(v).catch(() => []))[0]?.rawValue ?? null;
        else {
          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          ctx.drawImage(v, 0, 0);
          value = jsqr!(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data ?? null;
        }
        if (value?.startsWith('GCS-BK:')) {
          busy.current = true;
          submit.mutate(value);
        }
      }
      setTimeout(() => void tick(), 250);
    };
    void tick();
  };

  return (
    <Modal open={open} onClose={onClose} title="Check in">
      <div className="space-y-4">
        {submit.isSuccess && <Alert tone="success">{submit.data.alreadyRunning ? 'This session is already running.' : startNow ? 'Checked in. The session has started.' : 'Checked in.'}</Alert>}
        {submit.error && <Alert>{errText(submit.error)}</Alert>}
        <Checkbox label="Start the session now" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} />
        <div className="overflow-hidden rounded-xl border border-line bg-black">
          <video ref={video} className={scanning ? 'aspect-video w-full object-cover' : 'hidden'} muted playsInline aria-label="Camera preview" />
          {!scanning && (
            <button type="button" onClick={() => void scan()} className="flex aspect-video w-full flex-col items-center justify-center gap-2 text-sm text-muted hover:text-ink">
              <Camera className="h-8 w-8" aria-hidden /> Scan the customer's QR code
            </button>
          )}
        </div>
        {camError && <p className="text-sm text-amber-300">{camError}</p>}
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); submit.mutate(code.trim()); }}>
          <Field label="Or enter the booking number" className="flex-1">{(ids) => <Input {...ids} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="BK-000123" autoComplete="off" />}</Field>
          <Button type="submit" disabled={!code.trim() || submit.isPending}>Check in</Button>
        </form>
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------------- arrange the floor --------------------------------- */

function ArrangeDialog({ stations, onClose }: { stations: FloorStation[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>(() => {
    const out: Record<string, { x: number; y: number }> = {};
    stations.forEach((s, i) => (out[s.id] = s.floorX !== null && s.floorY !== null ? { x: s.floorX, y: s.floorY } : { x: i % 6, y: Math.floor(i / 6) }));
    return out;
  });
  const [pick, setPick] = useState<string | null>(null);
  const cols = Math.max(6, ...Object.values(pos).map((p) => p.x + 2));
  const rows = Math.max(4, ...Object.values(pos).map((p) => p.y + 2));
  const save = useMutation({
    mutationFn: () => api.put('/api/v1/admin/floor/layout', { positions: Object.entries(pos).map(([stationId, p]) => ({ stationId, ...p })) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor'] });
      onClose();
    },
  });
  const at = (x: number, y: number) => stations.find((s) => pos[s.id]?.x === x && pos[s.id]?.y === y);
  return (
    <Modal open onClose={onClose} title="Arrange the floor" size="xl">
      <p className="mb-3 text-sm text-muted">Pick a station, then the square where it stands in the cafe. Stations can swap places.</p>
      {save.error && <Alert className="mb-3">{errText(save.error)}</Alert>}
      <div className="grid gap-1.5 overflow-x-auto" style={{ gridTemplateColumns: `repeat(${cols}, minmax(5.5rem, 1fr))` }}>
        {Array.from({ length: rows * cols }, (_, i) => {
          const x = i % cols;
          const y = Math.floor(i / cols);
          const s = at(x, y);
          return (
            <button
              key={i}
              type="button"
              aria-label={s ? `${s.name}${pick === s.id ? ' (selected)' : ''}` : `Empty square ${x + 1}, ${y + 1}`}
              onClick={() => {
                if (s && (!pick || pick === s.id)) return setPick(pick === s.id ? null : s.id);
                if (!pick) return;
                setPos((p) => {
                  const next = { ...p };
                  const from = p[pick]!;
                  if (s) next[s.id] = from;
                  next[pick] = { x, y };
                  return next;
                });
                setPick(null);
              }}
              className={`h-16 rounded-lg border text-xs ${s ? (pick === s.id ? 'border-violet-400 bg-violet-400/20' : 'border-line bg-card') : 'border-dashed border-white/10 hover:border-white/30'}`}
            >
              {s?.name ?? ''}
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex gap-2">
        <Button onClick={() => save.mutate()} disabled={save.isPending}>Save layout</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </Modal>
  );
}


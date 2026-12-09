import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play, Plus, Square } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { useLiveQueries } from '../services/live.js';
import { DataTable, errText, Loading, PageHeader } from '../components/kit.js';
import { BillDialog, countdown } from '../components/ops-kit.js';
import { fmtDateTime, fmtMinutes, fmtTime, money, Pagination, useConfirm } from '../components/admin-ui.js';

interface FloorStation {
  id: string; name: string; consoleType: string; state: string;
  session: { id: string; status: string; startedAt: string; scheduledEndAt: string; remainingSeconds: number; overtime: boolean; bookingId: string; bookingNumber: string; walkIn: boolean; customerName: string | null; customerPhone: string | null; players: number; amount: string; balanceDue: string } | null;
}
interface Floor { serverTime: string; branch: { id: string; name: string }; branches: Array<{ id: string; name: string }>; stations: FloorStation[]; rules: { allowPause: boolean } }
interface HistoryRow { id: string; status: string; startedAt: string; endedAt: string | null; scheduledEndAt: string; totalPausedSeconds: number; overtimeAmount: string; station: { name: string }; booking: { bookingNumber: string; customerName: string | null; total: string }; sessionEvents: Array<{ type: string; minutesDelta: number | null; createdAt: string }> }

function useTick() {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
}

function ActiveSession({ s, station, allowPause, loadedAt, onBill }: { s: NonNullable<FloorStation['session']>; station: string; allowPause: boolean; loadedAt: number; onBill: (bookingId: string) => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { can } = useAuth();
  const operate = can('session:operate');
  const [err, setErr] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => {
      setErr(null);
      void qc.invalidateQueries({ queryKey: ['sessions-floor'] });
      void qc.invalidateQueries({ queryKey: ['sessions-history'] });
    },
    onError: (e) => setErr(errText(e)),
  });
  const remaining = s.status === 'PAUSED' ? s.remainingSeconds : s.remainingSeconds - Math.floor((Date.now() - loadedAt) / 1000);
  const extend = async (minutes: number) => {
    try {
      const p = await api.post<{ available: boolean; extraAmount: string; scheduledEndAt: string }>(`/api/v1/admin/sessions/${s.id}/extend`, { minutes, preview: true });
      if (!p.available) return setErr('The station is booked right after this session; it cannot be extended that long.');
      if ((await confirm({ title: `Extend by ${fmtMinutes(minutes)}?`, body: <>New end {fmtTime(p.scheduledEndAt)} · adds {money(p.extraAmount)} to the bill.</>, confirmLabel: 'Extend', tone: 'primary' })).ok) {
        run.mutate(() => api.post(`/api/v1/admin/sessions/${s.id}/extend`, { minutes }));
      }
    } catch (e) {
      setErr(errText(e));
    }
  };
  const end = async () => {
    const preview = await api.get<{ overtimeMinutes?: number; overtimeAmount?: string; balanceDue?: string }>(`/api/v1/admin/sessions/${s.id}/end-preview`).catch(() => null);
    const r = await confirm({
      title: `End the session on ${station}?`,
      body: <>The station is freed and the bill is shown for payment.{preview?.overtimeAmount && Number(preview.overtimeAmount) > 0 ? <> Overtime {money(preview.overtimeAmount)} will be added.</> : null}</>,
      confirmLabel: 'End session',
    });
    if (r.ok) run.mutate(async () => { const out = await api.post<{ bookingId: string }>(`/api/v1/admin/sessions/${s.id}/end`, {}); onBill(out.bookingId); });
  };
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold">{station}</p>
          <p className="text-xs text-muted">{s.customerName ?? 'Walk-in'}{s.customerPhone ? ` · ${s.customerPhone}` : ''} · {s.players}p</p>
        </div>
        <Badge tone={s.status === 'PAUSED' ? 'warning' : remaining < 0 ? 'danger' : 'success'}>{s.status === 'PAUSED' ? 'Paused' : remaining < 0 ? 'Overtime' : 'Running'}</Badge>
      </div>
      <p className={`mt-3 font-stat text-3xl tabular-nums ${remaining < 0 ? 'text-red-300' : remaining < 300 ? 'text-amber-300' : ''}`} aria-label="Time remaining">{countdown(remaining)}</p>
      <p className="text-xs text-muted">Started {fmtTime(s.startedAt)} · ends {fmtTime(s.scheduledEndAt)}</p>
      <p className="mt-1 text-xs"><Link className="text-gold-300 hover:underline" to={`/bookings?open=${s.bookingId}`}>{s.bookingNumber}</Link> · {money(s.amount)}{Number(s.balanceDue) > 0 ? <span className="text-amber-300"> · {money(s.balanceDue)} due</span> : <span className="text-emerald-300"> · paid</span>}</p>
      {err && <Alert className="mt-2">{err}</Alert>}
      {operate && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {[15, 30, 60].map((m) => <Button key={m} size="sm" variant="glass" disabled={run.isPending} onClick={() => void extend(m)}><Plus className="h-3.5 w-3.5" aria-hidden />{m}m</Button>)}
          {allowPause && <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => run.mutate(() => api.post(`/api/v1/admin/sessions/${s.id}/${s.status === 'PAUSED' ? 'resume' : 'pause'}`))}>{s.status === 'PAUSED' ? <><Play className="h-3.5 w-3.5" aria-hidden /> Resume</> : <><Pause className="h-3.5 w-3.5" aria-hidden /> Pause</>}</Button>}
          <Button size="sm" variant="danger" disabled={run.isPending} onClick={() => void end()}><Square className="h-3.5 w-3.5" aria-hidden /> End</Button>
        </div>
      )}
    </Card>
  );
}

export function SessionsPage() {
  useTick();
  const [branchId, setBranchId] = useState<string>('');
  const [page, setPage] = useState(1);
  const [bill, setBill] = useState<string | null>(null);
  const floor = useQuery({ queryKey: ['sessions-floor', branchId], queryFn: async () => ({ data: await api.get<Floor>(`/api/v1/admin/floor${branchId ? `?branchId=${branchId}` : ''}`), at: Date.now() }), refetchInterval: 30_000 });
  const history = useQuery({ queryKey: ['sessions-history', branchId, page], queryFn: () => api.getPage<HistoryRow[]>(`/api/v1/admin/sessions?page=${page}${branchId ? `&branchId=${branchId}` : ''}`) });
  useLiveQueries(['session', 'floor', 'booking'], [['sessions-floor'], ['sessions-history']]);
  const f = floor.data?.data;
  const active = f?.stations.filter((s) => s.session) ?? [];
  return (
    <section aria-label="Sessions">
      <PageHeader
        title="Sessions"
        actions={<>{f && f.branches.length > 1 && <Field label="Branch" className="w-48">{(ids) => <Select {...ids} value={branchId || f.branch.id} onChange={(e) => setBranchId(e.target.value)}>{f.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>}<Link to="/floor" className="self-end text-sm text-gold-300 underline-offset-4 hover:underline">Open live floor</Link></>}
      />
      {floor.error && <Alert className="mb-4">{errText(floor.error)}</Alert>}
      <h2 className="mb-3 font-semibold">Running now {f ? <span className="text-muted">({active.length} of {f.stations.length} stations)</span> : null}</h2>
      {floor.isPending ? <Loading /> : active.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {active.map((st) => <ActiveSession key={st.session!.id} s={st.session!} station={st.name} allowPause={f!.rules.allowPause} loadedAt={floor.data!.at} onBill={setBill} />)}
        </div>
      ) : (
        <Card className="p-6 text-sm text-muted">No sessions are running. <Link to="/floor" className="text-gold-300 underline">Start one from the floor</Link>.</Card>
      )}

      <h2 className="mb-3 mt-8 font-semibold">Session history</h2>
      {history.error && <Alert className="mb-3">{errText(history.error)}</Alert>}
      <DataTable
        loading={history.isPending}
        rows={history.data?.data}
        empty="No sessions yet."
        columns={[
          { header: 'Started', cell: (r) => fmtDateTime(r.startedAt) },
          { header: 'Station', cell: (r) => r.station.name },
          { header: 'Customer', cell: (r) => <><span className="block">{r.booking.customerName ?? 'Walk-in'}</span><span className="text-xs text-muted">{r.booking.bookingNumber}</span></> },
          { header: 'Played', cell: (r) => (r.endedAt ? fmtMinutes(Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60000 - r.totalPausedSeconds / 60))) : '—') },
          { header: 'Extensions', cell: (r) => { const ext = r.sessionEvents.filter((e) => e.type === 'EXTEND'); return ext.length ? `${ext.length} · +${fmtMinutes(ext.reduce((n, e) => n + (e.minutesDelta ?? 0), 0))}` : '—'; } },
          { header: 'Overtime', cell: (r) => (Number(r.overtimeAmount) > 0 ? money(r.overtimeAmount) : '—'), className: 'text-right' },
          { header: 'Status', cell: (r) => <Badge tone={r.status === 'ENDED' ? 'muted' : 'success'}>{r.status.toLowerCase()}</Badge> },
        ]}
      />
      <Pagination page={page} pageSize={30} total={history.data?.meta.total ?? 0} onPage={setPage} />
      <BillDialog target={bill ? { bookingId: bill } : null} onClose={() => setBill(null)} />
    </section>
  );
}

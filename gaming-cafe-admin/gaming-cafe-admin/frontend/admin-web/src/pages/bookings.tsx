import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { apiFieldErrors, DataTable, errText, PageHeader, ResourcePage, SaveBar } from '../components/kit.js';
import { CONSOLE_LABEL, hhmmToMinutes, minutesToHhmm, type StationRow } from '../types.js';
import { Link } from 'react-router-dom';
import { useLiveQueries } from '../services/live.js';

/*
 * Bookings, payments and coupons for cafe staff. Every action calls the booking/payment engine on the API,
 * which enforces the state machine, permissions and money limits; this UI never edits a status directly.
 */

type Status = 'HELD' | 'PENDING_PAYMENT' | 'CONFIRMED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED' | 'NO_SHOW';
const STATUS_LABEL: Record<Status, string> = { HELD: 'On hold', PENDING_PAYMENT: 'Awaiting payment', CONFIRMED: 'Confirmed', CHECKED_IN: 'Checked in', IN_PROGRESS: 'Playing', COMPLETED: 'Completed', CANCELLED: 'Cancelled', EXPIRED: 'Expired', NO_SHOW: 'No-show' };
const TONE: Record<Status, 'success' | 'warning' | 'muted' | 'brand' | 'danger'> = { HELD: 'warning', PENDING_PAYMENT: 'warning', CONFIRMED: 'success', CHECKED_IN: 'brand', IN_PROGRESS: 'brand', COMPLETED: 'muted', CANCELLED: 'danger', EXPIRED: 'muted', NO_SHOW: 'danger' };
const rupees = (v: string | number) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const newKey = () => (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '');

interface BookingRow {
  id: string;
  bookingNumber: string;
  status: Status;
  source: string;
  startAt: string;
  endAt: string;
  durationMinutes: number;
  players: number;
  total: string;
  amountPaid: string;
  amountRefunded: string;
  balanceDue: string;
  customerName: string | null;
  customerPhone: string | null;
  station: { name: string; code: string };
  branch: { name: string };
}
interface Payment {
  id: string;
  provider: 'RAZORPAY' | 'WALLET' | 'MANUAL';
  method: string;
  purpose: string;
  status: string;
  amount: string;
  amountRefunded: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  capturedAt: string | null;
  createdAt: string;
  failureReason?: string | null;
  paymentAttempts?: Array<{ attemptNo: number; status: string; errorCode: string | null; errorDescription: string | null; createdAt: string }>;
}
interface Refund { id: string; paymentId: string; amount: string; status: string; reason: string; failureReason: string | null; providerRefundId: string | null; createdAt: string }
interface BookingDetail extends Omit<BookingRow, 'station'> {
  station: { id: string; name: string; code: string };
  subtotal: string;
  couponDiscount: string;
  loyaltyDiscount: string;
  membershipDiscount: string;
  notes: string | null;
  cancelReason: string | null;
  refundable: string;
  user: { id: string; name: string | null; phone: string; walletBalance: string; loyaltyPoints: number } | null;
  coupon: { code: string } | null;
  bookingStatusHistories: Array<{ id: string; fromStatus: Status | null; toStatus: Status; actorType: string; reason: string | null; createdAt: string }>;
  payments: Payment[];
  refunds: Refund[];
  orders: Array<{ orderNumber: string; status: string; total: string; orderItems: Array<{ nameSnapshot: string; quantity: number; lineTotal: string }> }>;
}

export function BookingsPage() {
  const { can } = useAuth();
  useLiveQueries(['booking', 'payment', 'session'], [['bookings']]);
  const [from, setFrom] = useState(localDate());
  const [to, setTo] = useState(localDate(new Date(Date.now() + 6 * 86_400_000)));
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const params = new URLSearchParams({ page: String(page), pageSize: '25', ...(from ? { from } : {}), ...(to ? { to } : {}), ...(status ? { status } : {}), ...(q ? { q } : {}) });
  const list = useQuery({ queryKey: ['bookings', params.toString()], queryFn: () => api.getPage<BookingRow[]>(`/api/v1/admin/bookings?${params}`) });
  const total = list.data?.meta.total ?? 0;

  return (
    <section aria-label="Bookings">
      <PageHeader title="Bookings" description="Online and staff bookings. Payments and refunds are handled through the booking." actions={can('booking:manage') && <Button onClick={() => setCreating(true)}>New booking</Button>} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="From">{(ids) => <Input {...ids} type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />}</Field>
        <Field label="To">{(ids) => <Input {...ids} type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />}</Field>
        <Field label="Status">
          {(ids) => (
            <Select {...ids} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All</option>
              {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Search">{(ids) => <Input {...ids} placeholder="Booking no., phone, name" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />}</Field>
      </div>
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      <DataTable<BookingRow>
        rows={list.data?.data}
        loading={list.isPending}
        empty="No bookings in this range."
        onRowClick={(r) => setOpen(r.id)}
        columns={[
          { header: 'Booking', cell: (b) => <div><p className="font-medium">{b.bookingNumber}</p><p className="text-xs text-muted">{b.source === 'ONLINE' ? 'Online' : 'Staff'}</p></div> },
          { header: 'When', cell: (b) => <div><p>{when(b.startAt)}</p><p className="text-xs text-muted">{b.durationMinutes} min, {b.players} pl.</p></div> },
          { header: 'Station', cell: (b) => `${b.station.name} (${b.station.code})` },
          { header: 'Customer', cell: (b) => <div><p>{b.customerName ?? '—'}</p><p className="text-xs text-muted">{b.customerPhone}</p></div> },
          { header: 'Total', cell: (b) => <div><p className="font-medium">{rupees(b.total)}</p>{Number(b.balanceDue) > 0 && !['CANCELLED', 'EXPIRED', 'NO_SHOW'].includes(b.status) && <p className="text-xs text-warning">{rupees(b.balanceDue)} due</p>}</div> },
          { header: 'Status', cell: (b) => <Badge tone={TONE[b.status]}>{STATUS_LABEL[b.status]}</Badge> },
        ]}
      />
      {total > 25 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-muted">Page {page} of {Math.ceil(total / 25)}</span>
          <Button size="sm" variant="ghost" disabled={page * 25 >= total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      <Modal open={open !== null} onClose={() => setOpen(null)} title="Booking">
        {open && <BookingPanel id={open} />}
      </Modal>
      <Modal open={creating} onClose={() => setCreating(false)} title="New booking">
        {creating && <NewBooking onDone={(id) => { setCreating(false); setOpen(id); }} />}
      </Modal>
    </section>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <dt className="text-muted">{k}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

export function BookingPanel({ id }: { id: string }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['booking', id], queryFn: () => api.get<BookingDetail>(`/api/v1/admin/bookings/${id}`) });
  const [action, setAction] = useState<'cancel' | 'extend' | 'refund' | 'reschedule' | null>(null);
  useLiveQueries(['booking', 'payment', 'session'], [['booking', id]], (_e, p) => p.bookingId === id);
  const start = useMutation({ mutationFn: () => api.post('/api/v1/admin/check-in', { bookingId: id, startSession: true }), onSuccess: () => done() });
  const done = () => {
    setAction(null);
    void qc.invalidateQueries({ queryKey: ['booking', id] });
    void qc.invalidateQueries({ queryKey: ['bookings'] });
    void qc.invalidateQueries({ queryKey: ['payments'] });
  };
  const simple = useMutation({ mutationFn: (path: string) => api.post(`/api/v1/admin/bookings/${id}/${path}`, {}), onSuccess: done });
  const retry = useMutation({ mutationFn: (refundId: string) => api.post(`/api/v1/admin/refunds/${refundId}/retry`, {}), onSuccess: done });
  const sync = useMutation({ mutationFn: (paymentId: string) => api.post(`/api/v1/admin/payments/${paymentId}/sync`, {}), onSuccess: done });

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{errText(q.error)}</Alert>;
  const b = q.data;
  const holding = b.status === 'HELD' || b.status === 'PENDING_PAYMENT';
  const live = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'].includes(b.status);
  const err = errText(simple.error) ?? errText(retry.error) ?? errText(sync.error) ?? errText(start.error);
  const startable = (b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && new Date(b.startAt).getTime() - Date.now() < 15 * 60_000 && new Date(b.endAt) > new Date();

  return (
    <div className="max-h-[75vh] space-y-5 overflow-y-auto pr-1">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-xl font-bold">{b.bookingNumber}</h3>
        <Badge tone={TONE[b.status]}>{STATUS_LABEL[b.status]}</Badge>
      </div>
      {err && <Alert>{err}</Alert>}
      <dl className="divide-y divide-line/50">
        <Row k="When">{when(b.startAt)} to {new Date(b.endAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</Row>
        <Row k="Station">{b.station.name} ({b.branch.name})</Row>
        <Row k="Customer">{b.user ? `${b.user.name ?? 'No name'}, ${b.user.phone}` : (b.customerPhone ?? '—')}</Row>
        <Row k="Total">{rupees(b.total)}{Number(b.couponDiscount) > 0 && ` (coupon ${b.coupon?.code} −${rupees(b.couponDiscount)})`}</Row>
        <Row k="Paid / refunded">{rupees(b.amountPaid)} / {rupees(b.amountRefunded)}</Row>
        {Number(b.balanceDue) > 0 && <Row k="Balance due"><span className="text-warning">{rupees(b.balanceDue)}</span></Row>}
        {b.notes && <Row k="Notes">{b.notes}</Row>}
        {b.cancelReason && <Row k="Cancelled">{b.cancelReason}</Row>}
      </dl>

      {can('booking:manage') && (
        <div className="flex flex-wrap gap-2">
          {holding && <Button size="sm" disabled={simple.isPending} onClick={() => simple.mutate('confirm')}>Confirm (pay at cafe)</Button>}
          {startable && can('session:operate') && <Button size="sm" disabled={start.isPending} onClick={() => start.mutate()}>Check in and start</Button>}
          {(holding || b.status === 'CONFIRMED') && <Button size="sm" variant="glass" onClick={() => setAction('reschedule')}>Reschedule</Button>}
          {['CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'].includes(b.status) && can('pos:operate') && <Link to={`/pos?bookingId=${b.id}`} className="inline-flex h-9 items-center rounded-full border border-white/15 bg-white/5 px-4 text-sm font-semibold hover:bg-white/10">Open bill</Link>}
          {live && <Button size="sm" variant="glass" onClick={() => setAction('extend')}>Extend</Button>}
          {(holding || b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && <Button size="sm" variant="ghost" onClick={() => setAction('cancel')}>Cancel booking</Button>}
          {b.status === 'CONFIRMED' && new Date(b.startAt) < new Date() && <Button size="sm" variant="ghost" disabled={simple.isPending} onClick={() => simple.mutate('no-show')}>Mark no-show</Button>}
          {can('booking:refund') && Number(b.refundable) > 0 && b.payments.some((p) => ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status)) && <Button size="sm" variant="ghost" onClick={() => setAction('refund')}>Refund</Button>}
        </div>
      )}
      {action === 'cancel' && <CancelForm b={b} onDone={done} />}
      {action === 'extend' && <ExtendForm id={id} onDone={done} />}
      {action === 'refund' && <RefundForm b={b} onDone={done} />}
      {action === 'reschedule' && <RescheduleForm b={b} onDone={done} />}

      {b.orders.length > 0 && (
        <Card className="p-4">
          <h4 className="mb-2 text-sm font-semibold">Food pre-order</h4>
          {b.orders.map((o) => (
            <div key={o.orderNumber} className="text-sm">
              <p className="text-muted">{o.orderNumber}, {o.status.toLowerCase()}</p>
              <ul>{o.orderItems.map((i, n) => <li key={n}>{i.quantity} × {i.nameSnapshot} <span className="text-muted">{rupees(i.lineTotal)}</span></li>)}</ul>
            </div>
          ))}
        </Card>
      )}

      <Card className="p-4">
        <h4 className="mb-2 text-sm font-semibold">Payments</h4>
        {b.payments.length === 0 ? <p className="text-sm text-muted">No payments yet.</p> : (
          <ul className="space-y-3 text-sm">
            {b.payments.map((p) => (
              <li key={p.id}>
                <div className="flex items-center justify-between gap-3">
                  <span>{p.provider === 'RAZORPAY' ? 'Online' : p.provider === 'WALLET' ? 'Wallet' : 'At cafe'} {rupees(p.amount)} <Badge tone={p.status === 'CAPTURED' ? 'success' : p.status === 'FAILED' ? 'danger' : 'muted'}>{p.status.toLowerCase().replace('_', ' ')}</Badge></span>
                  {p.provider === 'RAZORPAY' && !['CAPTURED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(p.status) && can('finance:view') && <Button size="sm" variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate(p.id)}>Check with Razorpay</Button>}
                </div>
                {p.providerPaymentId && <p className="text-xs text-muted">{p.providerPaymentId}</p>}
                {p.paymentAttempts?.filter((a) => a.status === 'FAILED').map((a) => <p key={a.attemptNo} className="text-xs text-danger">Attempt {a.attemptNo}: {a.errorDescription ?? a.errorCode}</p>)}
              </li>
            ))}
          </ul>
        )}
        {b.refunds.length > 0 && (
          <ul className="mt-3 space-y-2 border-t border-line pt-3 text-sm">
            {b.refunds.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3">
                <span>Refund {rupees(r.amount)} <Badge tone={r.status === 'PROCESSED' ? 'success' : r.status === 'FAILED' ? 'danger' : 'warning'}>{r.status.toLowerCase()}</Badge><span className="block text-xs text-muted">{r.failureReason ?? r.reason}</span></span>
                {r.status === 'FAILED' && can('booking:refund') && <Button size="sm" variant="ghost" disabled={retry.isPending} onClick={() => retry.mutate(r.id)}>Retry</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-4">
        <h4 className="mb-2 text-sm font-semibold">History</h4>
        <ol className="space-y-1.5 text-sm">
          {b.bookingStatusHistories.map((h) => (
            <li key={h.id}>
              <span className="text-muted">{when(h.createdAt)}</span> {h.fromStatus ? `${STATUS_LABEL[h.fromStatus]} → ` : ''}{STATUS_LABEL[h.toStatus]} <span className="text-muted">({h.actorType.toLowerCase()})</span>
              {h.reason && <span className="block text-xs text-muted">{h.reason}</span>}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

function CancelForm({ b, onDone }: { b: BookingDetail; onDone: () => void }) {
  const { can } = useAuth();
  const { register, handleSubmit } = useForm({ defaultValues: { reason: '', refundAmount: can('booking:refund') ? b.refundable : '0', refundTo: 'ORIGINAL' } });
  const m = useMutation({ mutationFn: (v: object) => api.post(`/api/v1/admin/bookings/${b.id}/cancel`, v), onSuccess: onDone });
  const fe = apiFieldErrors(m.error);
  return (
    <form className="space-y-3 rounded-2xl border border-line p-4" onSubmit={handleSubmit((v) => m.mutate(v))} noValidate>
      <Field label="Reason" error={fe.reason}>{(ids) => <Input {...ids} {...register('reason')} placeholder="e.g. customer called to cancel" />}</Field>
      {can('booking:refund') && Number(b.refundable) > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`Refund (max ${rupees(b.refundable)})`} error={fe.refundAmount}>{(ids) => <Input {...ids} inputMode="decimal" {...register('refundAmount')} />}</Field>
          <Field label="Refund to">{(ids) => <Select {...ids} {...register('refundTo')}><option value="ORIGINAL">Original payment method</option><option value="WALLET">Customer wallet (instant)</option></Select>}</Field>
        </div>
      )}
      <SaveBar saving={m.isPending} error={m.error} label="Cancel booking" />
    </form>
  );
}

function ExtendForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [minutes, setMinutes] = useState(30);
  const preview = useQuery({ queryKey: ['extend-preview', id, minutes], queryFn: () => api.post<{ available: boolean; extraAmount: string; endAt: string }>(`/api/v1/admin/bookings/${id}/extend`, { minutes, preview: true }), retry: false });
  const m = useMutation({ mutationFn: () => api.post(`/api/v1/admin/bookings/${id}/extend`, { minutes }), onSuccess: onDone });
  return (
    <div className="space-y-3 rounded-2xl border border-line p-4">
      <Field label="Extra minutes">{(ids) => <Select {...ids} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{[15, 30, 45, 60, 90, 120].map((n) => <option key={n} value={n}>{n}</option>)}</Select>}</Field>
      {preview.data && <p className="text-sm">{preview.data.available ? `Until ${new Date(preview.data.endAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} for ${rupees(preview.data.extraAmount)} more.` : 'The station is booked right after; choose less time.'}</p>}
      {preview.error && <Alert>{errText(preview.error)}</Alert>}
      {m.error && <Alert>{errText(m.error)}</Alert>}
      <Button size="sm" disabled={m.isPending || !preview.data?.available} onClick={() => m.mutate()}>Extend</Button>
    </div>
  );
}

function RefundForm({ b, onDone }: { b: BookingDetail; onDone: () => void }) {
  const paid = b.payments.filter((p) => ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status));
  const [key] = useState(newKey);
  const { register, handleSubmit } = useForm({ defaultValues: { paymentId: paid[0]?.id ?? '', amount: '', reason: '', refundTo: 'ORIGINAL' } });
  const m = useMutation({ mutationFn: (v: object) => api.post('/api/v1/admin/refunds', v, { 'Idempotency-Key': key }), onSuccess: onDone });
  const fe = apiFieldErrors(m.error);
  return (
    <form className="space-y-3 rounded-2xl border border-line p-4" onSubmit={handleSubmit((v) => m.mutate(v))} noValidate>
      <Field label="Payment">{(ids) => <Select {...ids} {...register('paymentId')}>{paid.map((p) => <option key={p.id} value={p.id}>{p.provider === 'RAZORPAY' ? 'Online' : p.provider} {rupees(p.amount)} (refundable {rupees(Number(p.amount) - Number(p.amountRefunded))})</option>)}</Select>}</Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount" error={fe.amount}>{(ids) => <Input {...ids} inputMode="decimal" {...register('amount')} />}</Field>
        <Field label="Refund to">{(ids) => <Select {...ids} {...register('refundTo')}><option value="ORIGINAL">Original payment method</option><option value="WALLET">Customer wallet (instant)</option></Select>}</Field>
      </div>
      <Field label="Reason" error={fe.reason}>{(ids) => <Input {...ids} {...register('reason')} />}</Field>
      <SaveBar saving={m.isPending} error={m.error} label="Issue refund" />
    </form>
  );
}

type NewBookingForm = { stationId: string; date: string; startTime: string; durationMinutes: number; players: number; customerPhone: string; customerName: string; couponCode: string; notes: string };
interface PricePreview { subtotal: string; segments: Array<{ from: string; to: string; minutes: number; hourlyRate: string; ruleName: string; amount: string }> }

/** "1 hr", "1 hr 30 min", "45 min". */
const durLabel = (min: number) => { const h = Math.floor(min / 60), m = min % 60; return [h ? `${h} hr` : '', m ? `${m} min` : ''].filter(Boolean).join(' '); };
const clockLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

/** Details → Review → Confirmed, styled like the customer checkout's game stages. */
function NbSteps({ idx }: { idx: number }) {
  const steps = ['Details', 'Review', 'Confirmed'];
  return (
    <ol className="nb-steps" aria-label="Booking progress">
      {steps.map((s, i) => (
        <li key={s} aria-current={i === idx ? 'step' : undefined} className={i < idx ? 'is-done' : undefined}>
          <span className="nb-step-no">{i < idx ? '✓' : i + 1}</span>
          <span className="nb-step-label"><small>Stage {i + 1}</small>{s}</span>
          {i < steps.length - 1 && <span aria-hidden className="nb-step-line" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Staff booking for walk-in and phone customers: fill the details, review the session and the price (from the pricing
 * engine, same as the customer checkout), then confirm. The booking is confirmed at once and paid at the cafe.
 */
function NewBooking({ onDone }: { onDone: (id: string) => void }) {
  const stations = useQuery({ queryKey: ['stations-all'], queryFn: () => api.get<StationRow[]>('/api/v1/admin/stations?pageSize=100') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<{ booking: { slotIncrementMinutes: number; minBookingMinutes: number; maxBookingMinutes: number } }>('/api/v1/admin/settings') });
  const { register, handleSubmit, setValue, getValues } = useForm<NewBookingForm>({ defaultValues: { stationId: '', date: localDate(), startTime: '', durationMinutes: 60, players: 1, customerPhone: '', customerName: '', couponCode: '', notes: '' } });
  const [phase, setPhase] = useState<'details' | 'review' | 'done'>('details');
  const [quote, setQuote] = useState<PricePreview | null>(null);
  const [needStation, setNeedStation] = useState(false);
  const [created, setCreated] = useState<{ id: string; bookingNumber?: string; total?: string } | null>(null);
  useEffect(() => {
    const d = new Date();
    const step = settings.data?.booking.slotIncrementMinutes ?? 30;
    const m = Math.ceil((d.getHours() * 60 + d.getMinutes()) / step) * step;
    setValue('startTime', minutesToHhmm(Math.min(m, 1410)));
    if (settings.data) setValue('durationMinutes', Math.max(settings.data.booking.minBookingMinutes, 60));
  }, [settings.data, setValue]);

  const slot = (v: NewBookingForm) => {
    const [h, mm] = v.startTime.split(':').map(Number);
    return { stationId: v.stationId, date: v.date, startMinute: (h ?? 0) * 60 + (mm ?? 0), durationMinutes: Number(v.durationMinutes), players: Number(v.players) };
  };
  const preview = useMutation({
    mutationFn: (v: NewBookingForm) => api.post<PricePreview>('/api/v1/admin/pricing/preview', slot(v)),
    onSuccess: (q) => { setQuote(q); setPhase('review'); },
  });
  const m = useMutation({
    mutationFn: (v: NewBookingForm) =>
      api.post<{ id: string; bookingNumber?: string; total?: string }>('/api/v1/admin/bookings', {
        ...slot(v),
        customerPhone: v.customerPhone,
        ...(v.customerName ? { customerName: v.customerName } : {}),
        ...(v.couponCode ? { couponCode: v.couponCode } : {}),
        ...(v.notes ? { notes: v.notes } : {}),
      }),
    onSuccess: (r) => { setCreated(r); setPhase('done'); },
  });
  // A field error from the server (phone, coupon, time…) belongs to the form: go back to Details to fix it.
  const fe = apiFieldErrors(m.error ?? preview.error);
  useEffect(() => { if (m.error && Object.keys(apiFieldErrors(m.error)).length) setPhase('details'); }, [m.error]);

  const step = settings.data?.booking.slotIncrementMinutes ?? 30;
  const durations: number[] = [];
  for (let d = settings.data?.booking.minBookingMinutes ?? 60; d <= Math.min(settings.data?.booking.maxBookingMinutes ?? 480, 480); d += step) durations.push(d);

  const v = getValues();
  const station = stations.data?.find((s) => s.id === v.stationId);
  const first = quote?.segments[0];
  const last = quote?.segments[quote.segments.length - 1];

  return (
    <div className="nb max-h-[75vh] overflow-y-auto pr-1">
      <NbSteps idx={phase === 'details' ? 0 : phase === 'review' ? 1 : 2} />

      {/* Stage 1: details (kept mounted so Change details keeps what was typed) */}
      <form
        className={`mt-5 space-y-4 ${phase === 'details' ? '' : 'hidden'}`}
        onSubmit={handleSubmit((val) => { setNeedStation(!val.stationId); if (val.stationId) { m.reset(); preview.mutate(val); } })}
        noValidate
      >
        <p className="text-sm text-muted">For walk-in and phone customers. The booking is confirmed at once and paid at the cafe.</p>
        <Field label="Station" error={fe.stationId ?? (needStation ? 'Choose a station' : undefined)}>{(ids) => <Select {...ids} {...register('stationId')}><option value="">Choose…</option>{stations.data?.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name} ({CONSOLE_LABEL[s.consoleType] ?? s.consoleType}, {s.branch.name})</option>)}</Select>}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date" error={fe.date}>{(ids) => <Input {...ids} type="date" {...register('date')} />}</Field>
          <Field label="Start time" error={fe.startMinute}>{(ids) => <Input {...ids} type="time" step={step * 60} {...register('startTime')} />}</Field>
          <Field label="Duration" error={fe.durationMinutes}>{(ids) => <Select {...ids} {...register('durationMinutes', { valueAsNumber: true })}>{durations.map((d) => <option key={d} value={d}>{durLabel(d)}</option>)}</Select>}</Field>
          <Field label="Players" error={fe.players}>{(ids) => <Input {...ids} type="number" min={1} max={16} {...register('players', { valueAsNumber: true })} />}</Field>
          <Field label="Customer mobile" error={fe.customerPhone}>{(ids) => <Input {...ids} type="tel" placeholder="98765 43210" {...register('customerPhone')} />}</Field>
          <Field label="Customer name (optional)" error={fe.customerName}>{(ids) => <Input {...ids} {...register('customerName')} />}</Field>
          <Field label="Coupon (optional)" error={fe.couponCode}>{(ids) => <Input {...ids} {...register('couponCode')} />}</Field>
        </div>
        <Field label="Notes" error={fe.notes}>{(ids) => <Textarea {...ids} rows={2} {...register('notes')} />}</Field>
        {(preview.error || m.error) && !Object.keys(fe).length && <Alert>{errText(preview.error ?? m.error)}</Alert>}
        <div className="flex justify-end">
          <Button type="submit" disabled={preview.isPending}>{preview.isPending ? 'Checking price…' : 'Review booking'}</Button>
        </div>
      </form>

      {/* Stage 2: review — mission briefing + your total + confirm */}
      {phase === 'review' && quote && first && last && (
        <div className="mt-5 space-y-4">
          <section className="nb-mission" aria-labelledby="nb-title">
            <p className="nb-kicker">● Mission briefing</p>
            {station && <p className="nb-console">{CONSOLE_LABEL[station.consoleType] ?? station.consoleType}</p>}
            <h3 id="nb-title" className="nb-title">Your gaming session</h3>
            <p className="mt-2 text-lg text-ink">{when(first.from)} to {clockLabel(last.to)}</p>
            <p className="text-muted">{durLabel(Number(v.durationMinutes))}, {v.players} player{Number(v.players) > 1 ? 's' : ''}</p>
            <p className="mt-1 text-sm text-muted">
              {station ? `${station.name} · ${station.branch.name}` : ''}
              {v.customerName || v.customerPhone ? ` · ${[v.customerName, v.customerPhone].filter(Boolean).join(', ')}` : ''}
            </p>
            <button type="button" className="nb-link mt-3" onClick={() => setPhase('details')}>Change details</button>
            <div className="nb-amt" aria-live="polite">
              <p className="nb-amt-row"><span>Game</span><strong>{rupees(quote.subtotal)}</strong></p>
              <p className="nb-amt-total"><span>Total</span><strong>{rupees(quote.subtotal)}</strong></p>
            </div>
          </section>

          <section className="nb-price" aria-labelledby="nb-total-title">
            <h3 id="nb-total-title" className="nb-h"><span aria-hidden>🎮</span>Your total</h3>
            <dl className="mt-3">
              {quote.segments.map((s) => (
                <div key={s.from} className="nb-price-row">
                  <dt>{durLabel(s.minutes)} at {rupees(s.hourlyRate)}/hr{s.ruleName !== 'Base price' ? ` · ${s.ruleName}` : ''}</dt>
                  <dd>{rupees(s.amount)}</dd>
                </div>
              ))}
            </dl>
            <div className="nb-total-row">
              <span className="nb-total-label">Total</span>
              <strong className="nb-total">{rupees(quote.subtotal)}</strong>
            </div>
            {v.couponCode && <p className="mt-2 text-xs text-muted">Coupon {v.couponCode.toUpperCase()} is applied when you confirm.</p>}
          </section>

          {m.error && <Alert>{errText(m.error)}</Alert>}
          <button type="button" className="nb-cta" disabled={m.isPending} onClick={() => m.mutate(getValues())}>
            ▶ {m.isPending ? 'Confirming…' : 'Confirm booking'}
          </button>
          <p className="text-center text-sm text-muted">Pay at the cafe. The booking is confirmed straight away.</p>
        </div>
      )}

      {/* Stage 3: confirmed */}
      {phase === 'done' && created && (
        <div className="nb-done mt-6">
          <span className="nb-done-tick" aria-hidden>✓</span>
          <h3 className="nb-title">Booking confirmed</h3>
          {created.bookingNumber && <p className="nb-done-no">{created.bookingNumber}</p>}
          {quote && first && last && <p className="mt-2 text-muted">{when(first.from)} to {clockLabel(last.to)} · {rupees(created.total ?? quote.subtotal)}</p>}
          <Button className="mt-5" onClick={() => onDone(created.id)}>Open booking</Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Payments
interface PaymentRow extends Payment {
  booking: { id: string; bookingNumber: string } | null;
  user: { name: string | null; phone: string } | null;
  refunds: Array<{ id: string; amount: string; status: string; failureReason: string | null }>;
}
interface Summary { gross: string; refunded: string; net: string; walletTopups: string; byProvider: Array<{ provider: string; count: number; amount: string }> }
interface Reconcile { matched: number; recovered: string[]; missingLocally: string[]; amountMismatch: string[]; notCapturedAtRazorpay: string[]; checked: number }

export function PaymentsPage() {
  const [from, setFrom] = useState(localDate(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(localDate());
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const summary = useQuery({ queryKey: ['payments-summary', from, to], queryFn: () => api.get<Summary>(`/api/v1/admin/payments/summary?from=${from}&to=${to}`) });
  const list = useQuery({ queryKey: ['payments', status, page], queryFn: () => api.getPage<PaymentRow[]>(`/api/v1/admin/payments?page=${page}${status ? `&status=${status}` : ''}`) });
  const reconcile = useMutation({ mutationFn: () => api.post<Reconcile>('/api/v1/admin/payments/reconcile', { from, to }) });
  const total = list.data?.meta.total ?? 0;
  return (
    <section aria-label="Payments">
      <PageHeader title="Payments" description="Money collected through your own Razorpay account settles directly to your bank. Wallet payments use customers' prepaid balance." />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="From">{(ids) => <Input {...ids} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="To">{(ids) => <Input {...ids} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Button variant="glass" disabled={reconcile.isPending} onClick={() => reconcile.mutate()}>{reconcile.isPending ? 'Checking with Razorpay…' : 'Reconcile with Razorpay'}</Button>
      </div>
      {summary.error && <Alert className="mb-4">{errText(summary.error)}</Alert>}
      {summary.data && (
        <dl className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[['Collected', summary.data.gross], ['Refunded', summary.data.refunded], ['Net', summary.data.net], ['Wallet top-ups', summary.data.walletTopups]].map(([l, v]) => (
            <Card key={l} className="min-w-0 p-4"><dt className="text-sm text-muted">{l}</dt><dd className="mt-1 break-words font-stat text-2xl font-bold">{rupees(v!)}</dd></Card>
          ))}
        </dl>
      )}
      {summary.data && summary.data.byProvider.length > 0 && (
        <p className="mb-6 text-sm text-muted">{summary.data.byProvider.map((p) => `${p.provider === 'RAZORPAY' ? 'Online' : p.provider === 'WALLET' ? 'Wallet' : 'At cafe'}: ${p.count} payments, ${rupees(p.amount)}`).join('; ')}</p>
      )}
      {reconcile.error && <Alert className="mb-4">{errText(reconcile.error)}</Alert>}
      {reconcile.data && (
        <Alert tone={reconcile.data.missingLocally.length || reconcile.data.amountMismatch.length || reconcile.data.notCapturedAtRazorpay.length ? 'warning' : 'success'} className="mb-6">
          Checked {reconcile.data.checked} Razorpay payments: {reconcile.data.matched} matched, {reconcile.data.recovered.length} recovered (now applied).
          {reconcile.data.missingLocally.length > 0 && ` ${reconcile.data.missingLocally.length} not created by this system (${reconcile.data.missingLocally.join(', ')}).`}
          {reconcile.data.amountMismatch.length > 0 && ` Amount mismatch: ${reconcile.data.amountMismatch.join(', ')}.`}
          {reconcile.data.notCapturedAtRazorpay.length > 0 && ` Captured here but not at Razorpay: ${reconcile.data.notCapturedAtRazorpay.length}.`}
        </Alert>
      )}
      <div className="mb-3 w-48">
        <Field label="Status">{(ids) => <Select {...ids} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'FAILED', 'CREATED'].map((s) => <option key={s} value={s}>{s.toLowerCase().replace('_', ' ')}</option>)}</Select>}</Field>
      </div>
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      <DataTable<PaymentRow>
        rows={list.data?.data}
        loading={list.isPending}
        empty="No payments yet."
        columns={[
          { header: 'Date', cell: (p) => when(p.capturedAt ?? p.createdAt) },
          { header: 'For', cell: (p) => (p.booking ? p.booking.bookingNumber : p.purpose === 'WALLET_TOPUP' ? 'Wallet top-up' : p.purpose.toLowerCase()) },
          { header: 'Customer', cell: (p) => p.user?.name ?? p.user?.phone ?? '—' },
          { header: 'Method', cell: (p) => <div><p>{p.provider === 'RAZORPAY' ? 'Online' : p.provider === 'WALLET' ? 'Wallet' : 'At cafe'}</p>{p.providerPaymentId && <p className="text-xs text-muted">{p.providerPaymentId}</p>}</div> },
          { header: 'Amount', cell: (p) => <div><p className="font-medium">{rupees(p.amount)}</p>{Number(p.amountRefunded) > 0 && <p className="text-xs text-muted">−{rupees(p.amountRefunded)} refunded</p>}</div> },
          { header: 'Status', cell: (p) => <Badge tone={p.status === 'CAPTURED' ? 'success' : p.status === 'FAILED' ? 'danger' : p.status.includes('REFUNDED') ? 'warning' : 'muted'}>{p.status.toLowerCase().replace('_', ' ')}</Badge> },
        ]}
      />
      {total > 25 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-muted">Page {page} of {Math.ceil(total / 25)}</span>
          <Button size="sm" variant="ghost" disabled={page * 25 >= total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Coupons
interface CouponRow { id: string; code: string; description: string | null; type: 'PERCENT' | 'FLAT'; value: string; maxDiscount: string | null; minOrderAmount: string | null; scope: string; firstBookingOnly: boolean; validFrom: string | null; validTo: string | null; usageLimit: number | null; perUserLimit: number | null; usedCount: number; isActive: boolean }
const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
const nullNum = (v: unknown) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

function CouponForm({ initial, save, saving, error }: { initial: CouponRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const { register, handleSubmit, watch } = useForm({
    defaultValues: {
      code: initial?.code ?? '', description: initial?.description ?? '', type: initial?.type ?? 'PERCENT', value: initial?.value ?? '', maxDiscount: initial?.maxDiscount ?? '', minOrderAmount: initial?.minOrderAmount ?? '',
      scope: initial?.scope ?? 'BOOKING', firstBookingOnly: initial?.firstBookingOnly ?? false, validFrom: toLocal(initial?.validFrom ?? null), validTo: toLocal(initial?.validTo ?? null),
      usageLimit: initial?.usageLimit ?? '', perUserLimit: initial?.perUserLimit ?? 1, isActive: initial?.isActive ?? true,
    },
  });
  const fe = apiFieldErrors(error);
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={handleSubmit((v) =>
        save({
          ...v,
          description: v.description || null,
          maxDiscount: v.maxDiscount || null,
          minOrderAmount: v.minOrderAmount || null,
          validFrom: v.validFrom ? new Date(v.validFrom).toISOString() : null,
          validTo: v.validTo ? new Date(v.validTo).toISOString() : null,
          usageLimit: nullNum(v.usageLimit),
          perUserLimit: nullNum(v.perUserLimit),
        }),
      )}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Code" hint="Customers type this at checkout" error={fe.code}>{(ids) => <Input {...ids} className="uppercase" {...register('code')} />}</Field>
        <Field label="Applies to">{(ids) => <Select {...ids} {...register('scope')}><option value="BOOKING">Gaming time</option><option value="FOOD">Food & drinks</option><option value="ANY">Whole bill</option></Select>}</Field>
        <Field label="Type">{(ids) => <Select {...ids} {...register('type')}><option value="PERCENT">Percentage off</option><option value="FLAT">Fixed amount off</option></Select>}</Field>
        <Field label={watch('type') === 'PERCENT' ? 'Percent' : 'Amount (₹)'} error={fe.value}>{(ids) => <Input {...ids} inputMode="decimal" {...register('value')} />}</Field>
        {watch('type') === 'PERCENT' && <Field label="Max discount (₹, optional)" error={fe.maxDiscount}>{(ids) => <Input {...ids} inputMode="decimal" {...register('maxDiscount')} />}</Field>}
        <Field label="Minimum bill (₹, optional)" error={fe.minOrderAmount}>{(ids) => <Input {...ids} inputMode="decimal" {...register('minOrderAmount')} />}</Field>
        <Field label="Valid from (optional)" error={fe.validFrom}>{(ids) => <Input {...ids} type="datetime-local" {...register('validFrom')} />}</Field>
        <Field label="Valid until (optional)" error={fe.validTo}>{(ids) => <Input {...ids} type="datetime-local" {...register('validTo')} />}</Field>
        <Field label="Total uses (optional)" error={fe.usageLimit}>{(ids) => <Input {...ids} type="number" min={1} {...register('usageLimit')} />}</Field>
        <Field label="Uses per customer" error={fe.perUserLimit}>{(ids) => <Input {...ids} type="number" min={1} {...register('perUserLimit')} />}</Field>
      </div>
      <Field label="Description (internal)" error={fe.description}>{(ids) => <Input {...ids} {...register('description')} />}</Field>
      <div className="flex flex-wrap gap-6 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" {...register('firstBookingOnly')} /> First booking only</label>
        <label className="flex items-center gap-2"><input type="checkbox" {...register('isActive')} /> Active</label>
      </div>
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

export function CouponsPage() {
  const { can } = useAuth();
  return (
    <ResourcePage<CouponRow>
      title="Coupons"
      description="Discount codes customers can use at checkout. Usage limits are enforced at the moment of booking."
      endpoint="/coupons"
      canManage={can('pricing:manage')}
      newLabel="New coupon"
      columns={[
        { header: 'Code', cell: (c) => <div><p className="font-stat text-lg font-bold">{c.code}</p>{c.description && <p className="text-xs text-muted">{c.description}</p>}</div> },
        { header: 'Discount', cell: (c) => (c.type === 'PERCENT' ? `${Number(c.value)}%${c.maxDiscount ? ` (max ${rupees(c.maxDiscount)})` : ''}` : rupees(c.value)) },
        { header: 'Used', cell: (c) => `${c.usedCount}${c.usageLimit ? ` / ${c.usageLimit}` : ''}` },
        { header: 'Valid', cell: (c) => (c.validTo ? `until ${new Date(c.validTo).toLocaleDateString('en-IN')}` : 'No end date') },
        { header: '', cell: (c) => <div className="flex gap-1">{c.firstBookingOnly && <Badge tone="brand">first booking</Badge>}{!c.isActive && <Badge>off</Badge>}</div> },
      ]}
      renderForm={(p) => <CouponForm {...p} />}
    />
  );
}

/** Move a booking that has not started to another time and/or station (same length; the agreed price is kept). */
function RescheduleForm({ b, onDone }: { b: BookingDetail; onDone: () => void }) {
  const stations = useQuery({ queryKey: ['stations-all'], queryFn: () => api.get<StationRow[]>('/api/v1/admin/stations?pageSize=100') });
  const local = new Date(new Date(b.startAt).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString();
  const [stationId, setStationId] = useState(b.station.id);
  const [date, setDate] = useState(local.slice(0, 10));
  const [time, setTime] = useState(local.slice(11, 16));
  const [reason, setReason] = useState('');
  const body = { stationId, date, startMinute: hhmmToMinutes(time), durationMinutes: b.durationMinutes, ...(reason ? { reason } : {}) };
  const preview = useQuery({ queryKey: ['reschedule', b.id, JSON.stringify(body)], queryFn: () => api.post<{ available: boolean; startAt: string; stationName: string; keptPrice: string; listPriceAtNewTime: string }>(`/api/v1/admin/bookings/${b.id}/reschedule`, { ...body, preview: true }), retry: false });
  const m = useMutation({ mutationFn: () => api.post(`/api/v1/admin/bookings/${b.id}/reschedule`, body), onSuccess: onDone });
  const sameBranch = stations.data?.filter((s) => s.branch.name === b.branch.name && s.isActive) ?? [];
  return (
    <Card className="space-y-3 p-4">
      <h4 className="text-sm font-semibold">Reschedule ({b.durationMinutes} min)</h4>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Station">{(ids) => <Select {...ids} value={stationId} onChange={(e) => setStationId(e.target.value)}>{sameBranch.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}{!sameBranch.length && <option value={b.station.id}>{b.station.name}</option>}</Select>}</Field>
        <Field label="Date">{(ids) => <Input {...ids} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Start">{(ids) => <Input {...ids} type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} />}</Field>
      </div>
      <Field label="Reason (optional)">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      {preview.error && <Alert tone="warning">{errText(preview.error)}</Alert>}
      {preview.data && (preview.data.available ? <p className="text-sm">Free. The customer keeps the agreed price of {rupees(preview.data.keptPrice)}{preview.data.listPriceAtNewTime !== preview.data.keptPrice ? ` (that time normally costs ${rupees(preview.data.listPriceAtNewTime)})` : ''}. They get a WhatsApp with the new time.</p> : <Alert tone="warning">{preview.data.stationName} is booked at that time.</Alert>)}
      {m.error && <Alert>{errText(m.error)}</Alert>}
      <Button size="sm" disabled={m.isPending || !preview.data?.available} onClick={() => m.mutate()}>Move booking</Button>
    </Card>
  );
}

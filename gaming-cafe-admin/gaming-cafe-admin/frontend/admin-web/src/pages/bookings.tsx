import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { apiFieldErrors, DataTable, errText, PageHeader, ResourcePage, SaveBar } from '../components/kit.js';
import { SETUP_TYPE_LABEL, hhmmToMinutes, minutesToHhmm, type StationRow } from '../types.js';
import { clearBookingDraft, readBookingDraft, saveBookingDraft } from '../components/booking-draft.js';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BOOKING_PAYMENT_STATUSES, PAYMENT_STATUS_LABEL, setupSlotMinutes } from '@gcs/shared';
import { BillDialog, openPdf, QuickCollect, QuickPay, tendersMissingReference, tendersPayload, type Tender } from '../components/ops-kit.js';
import { BOOKING_STATUS_LABEL, BookingStatusBadge, DateRangeFilter, FilterSelect, fmtDateTime, METHOD_LABEL, Pagination, PaymentStatusBadge, rangeFor, SOURCE_LABEL, StatCard, useConfirm, type DateRange, isMobile, MOBILE_ERROR, PlayerPicker, MOBILE_INPUT, mobileDigits, mobileHint, TimeSelect, to12h, useToast } from '../components/admin-ui.js';
import { useLiveQueries } from '../services/live.js';
import { SlotSeats, type DaySchedule } from '../components/slot-seats.js';
import { SnackPicker, type SnackCart } from '../components/snack-picker.js';
import { usePlayerSizes } from '../components/price-list-editor.js';

/*
 * Bookings, payments and coupons for cafe staff. Every action calls the booking/payment engine on the API,
 * which enforces the state machine, permissions and money limits; this UI never edits a status directly.
 */

type Status = 'HELD' | 'PENDING_PAYMENT' | 'CONFIRMED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED' | 'NO_SHOW';
const STATUS_LABEL: Record<Status, string> = { HELD: 'On hold', PENDING_PAYMENT: 'Awaiting payment', CONFIRMED: 'Confirmed', CHECKED_IN: 'Checked in', IN_PROGRESS: 'Playing', COMPLETED: 'Completed', CANCELLED: 'Cancelled', EXPIRED: 'Expired', NO_SHOW: 'No-show' };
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
  outstanding: string;
  paymentStatus: string;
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
  reference?: string | null;
  receivedByName?: string | null;
  paymentAttempts?: Array<{ attemptNo: number; status: string; errorCode: string | null; errorDescription: string | null; createdAt: string }>;
}
interface Refund { id: string; paymentId: string; amount: string; status: string; reason: string; failureReason: string | null; providerRefundId: string | null; createdAt: string; initiatedByName?: string | null }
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
  const navigate = useNavigate();
  const qcPage = useQueryClient();
  const { can } = useAuth();
  useLiveQueries(['booking', 'payment', 'session'], [['bookings']]);
  const [search, setSearch] = useSearchParams();
  const [from, setFrom] = useState(localDate());
  const [to, setTo] = useState(localDate(new Date(Date.now() + 6 * 86_400_000)));
  const [status, setStatus] = useState('');
  const [paymentStatus, setPaymentStatus] = useState(search.get('payment') ?? '');
  const [source, setSource] = useState('');
  // Setup filter: each setup (station) has its own bookings and slots.
  const [setupId, setSetupId] = useState(() => search.get('setup') ?? ''); // Setup management → "View bookings"
  const setupList = useQuery({ queryKey: ['stations-all'], queryFn: () => api.get<StationRow[]>('/api/v1/admin/stations?pageSize=100') });
  const [q, setQ] = useState(() => search.get('q') ?? '');
  const [page, setPage] = useState(1);
  const open = search.get('open');
  // Sidebar search (?q=) and the dashboard's "New booking" (?new=1) land here.
  const urlQ = search.get('q');
  const wantsNew = search.get('new') === '1';
  useEffect(() => {
    if (urlQ !== null) { setQ(urlQ); setPage(1); setFrom(''); setTo(''); }
  }, [urlQ]);
  useEffect(() => {
    if (!wantsNew) return;
    if (can('booking:manage')) setCreating(true);
    else clearBookingDraft();
    const next = new URLSearchParams(search);
    next.delete('new');
    setSearch(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsNew]);
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(search);
    if (id) next.set('open', id);
    else next.delete('open');
    setSearch(next, { replace: true });
  };
  const [creating, setCreating] = useState(false);
  /** Bookings just made in New booking: pinned above the list so they are seen even on another page or date. */
  const [justBooked, setJustBooked] = useState<OfficeResult | null>(null);
  const afterBooking = (r: OfficeResult) => {
    setJustBooked(r);
    // Clear filters that could hide the new booking, back to page 1, and fetch the list again now.
    setStatus(''); setPaymentStatus(''); setSource(''); setQ(''); setPage(1);
    void qcPage.invalidateQueries({ queryKey: ['bookings'], refetchType: 'all' });
    void qcPage.invalidateQueries({ queryKey: ['payments-outstanding'] });
  };
  const params = new URLSearchParams({ page: String(page), pageSize: '25', ...(from ? { from } : {}), ...(to ? { to } : {}), ...(status ? { status } : {}), ...(paymentStatus ? { paymentStatus } : {}), ...(source ? { source } : {}), ...(setupId ? { stationId: setupId } : {}), ...(q ? { q } : {}) });
  const list = useQuery({ queryKey: ['bookings', params.toString()], queryFn: () => api.getPage<BookingRow[]>(`/api/v1/admin/bookings?${params}`), refetchOnMount: 'always', refetchOnWindowFocus: true, refetchInterval: 30_000 });
  const reset = (fn: () => void) => { fn(); setPage(1); };

  return (
    <section aria-label="Bookings">
      <PageHeader title="Bookings" actions={can('booking:manage') && <Button onClick={() => setCreating(true)}>New booking</Button>} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="From">{(ids) => <Input {...ids} type="date" value={from} onChange={(e) => reset(() => setFrom(e.target.value))} />}</Field>
        <Field label="To">{(ids) => <Input {...ids} type="date" value={to} onChange={(e) => reset(() => setTo(e.target.value))} />}</Field>
        <FilterSelect label="Booking status" value={status} onChange={(v) => reset(() => setStatus(v))} options={[['', 'All'], ...Object.entries(BOOKING_STATUS_LABEL)]} />
        <FilterSelect label="Payment" value={paymentStatus} onChange={(v) => reset(() => setPaymentStatus(v))} options={[['', 'All'], ...BOOKING_PAYMENT_STATUSES.map((s) => [s, PAYMENT_STATUS_LABEL[s]] as [string, string])]} />
        <FilterSelect label="Setup" value={setupId} onChange={(v) => reset(() => setSetupId(v))} options={[['', 'All setups'], ...(setupList.data ?? []).map((st) => [st.id, st.name] as [string, string])]} className="w-44" />
        <FilterSelect label="Source" value={source} onChange={(v) => reset(() => setSource(v))} options={[['', 'All'], ...Object.entries(SOURCE_LABEL)]} className="w-36" />
        <Field label="Search">{(ids) => <Input {...ids} placeholder="Booking no., phone, name" value={q} onChange={(e) => reset(() => setQ(e.target.value))} />}</Field>
        {(from || to) && <Button size="sm" variant="ghost" onClick={() => reset(() => { setFrom(''); setTo(''); })}>All dates</Button>}
      </div>
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      {justBooked && (
        <div className="nb-added" role="status">
          <div className="nb-added-head">
            <span className="nb-added-icon" aria-hidden>✓</span>
            <div className="min-w-0 flex-1">
              <p className="nb-added-title">New booking added</p>
              <p className="nb-added-sub">{justBooked.bookings.length} booking{justBooked.bookings.length === 1 ? '' : 's'} saved just now</p>
            </div>
            <button type="button" className="nb-added-close" onClick={() => setJustBooked(null)} aria-label="Dismiss">✕</button>
          </div>
          <ul className="nb-added-list">
            {justBooked.bookings.map((b) => (
              <li key={b.id} className="nb-added-row">
                <div className="min-w-0">
                  <p className="nb-added-no">{b.bookingNumber}</p>
                  <p className="nb-added-station">{b.stationName}</p>
                </div>
                <dl className="nb-added-money">
                  <div><dt>Total</dt><dd>{rupees(b.total)}</dd></div>
                  <div><dt>Paid</dt><dd>{rupees(b.paid)}</dd></div>
                  <div><dt>Balance</dt><dd className={Number(b.outstanding) > 0 ? 'is-due' : 'is-clear'}>{rupees(b.outstanding)}</dd></div>
                </dl>
                <div className="nb-added-actions">
                  <PaymentStatusBadge status={b.paymentStatus} />
                  <button type="button" className="nb-added-open" onClick={() => setOpen(b.id)}>Open</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DataTable<BookingRow>
        rows={list.data?.data}
        loading={list.isPending}
        empty="No bookings match these filters."
        onRowClick={(r) => setOpen(r.id)}
        columns={[
          { header: 'Booking', cell: (b) => <div><p className="font-medium">{b.bookingNumber}</p><p className="text-xs text-muted">{SOURCE_LABEL[b.source] ?? b.source}</p></div> },
          { header: 'When', cell: (b) => <div><p>{when(b.startAt)}</p><p className="text-xs text-muted">{b.durationMinutes} min, {b.players} pl.</p></div> },
          { header: 'Station', cell: (b) => `${b.station.name} (${b.station.code})` },
          { header: 'Customer', cell: (b) => <div><p>{b.customerName ?? '—'}</p><p className="text-xs text-muted">{b.customerPhone}</p></div> },
          { header: 'Amount', cell: (b) => (
            <div className="text-sm">
              <p className="font-medium">Total {rupees(b.total)}</p>
              <p className="text-xs text-muted">Paid {rupees(Number(b.amountPaid) - Number(b.amountRefunded))}</p>
              {!['CANCELLED', 'EXPIRED', 'NO_SHOW'].includes(b.status) && <p className={`text-xs ${Number(b.outstanding) > 0 ? 'text-warning' : 'text-emerald-300'}`}>Balance {rupees(b.outstanding)}</p>}
            </div>
          ) },
          { header: 'Status', cell: (b) => <BookingStatusBadge status={b.status} /> },
          { header: 'Payment', cell: (b) => <PaymentStatusBadge status={b.paymentStatus} /> },
        ]}
      />
      <Pagination page={page} pageSize={25} total={list.data?.meta.total ?? 0} onPage={setPage} />
      <Modal open={open !== null} onClose={() => setOpen(null)} title="Booking" size="lg">
        {open && <BookingPanel id={open} />}
      </Modal>
      <Modal open={creating} onClose={() => setCreating(false)} title="New booking" size="lg">
        {creating && <NewBooking onDone={(id) => { setCreating(false); setOpen(id); }} onBooked={afterBooking} onPaid={() => { setCreating(false); navigate('/bookings'); }} />}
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
  const [collect, setCollect] = useState(false);
  const confirm = useConfirm();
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
  const collectable = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'].includes(b.status) && Number(b.outstanding) > 0;
  const noShow = async () => { if ((await confirm({ title: 'Mark as no-show?', body: 'The slot is released. Any payment stays recorded; refund it separately if needed.', confirmLabel: 'Mark no-show' })).ok) simple.mutate('no-show'); };
  const confirmUnpaid = async () => { if ((await confirm({ title: 'Confirm without online payment?', body: 'The booking is confirmed and stays Unpaid until the money is collected at the cafe.', confirmLabel: 'Confirm booking', tone: 'primary' })).ok) simple.mutate('confirm'); };
  const live = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'].includes(b.status);
  const err = errText(simple.error) ?? errText(retry.error) ?? errText(sync.error) ?? errText(start.error);
  const startable = (b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && new Date(b.startAt).getTime() - Date.now() < 15 * 60_000 && new Date(b.endAt) > new Date();

  return (
    <div className="max-h-[75vh] space-y-5 overflow-y-auto pr-1">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-xl font-bold">{b.bookingNumber}</h3>
        <BookingStatusBadge status={b.status} />
        <PaymentStatusBadge status={b.paymentStatus} />
        <span className="text-xs text-muted">{SOURCE_LABEL[b.source] ?? b.source}</span>
      </div>
      {err && <Alert>{err}</Alert>}
      <dl className="divide-y divide-line/50">
        <Row k="When">{when(b.startAt)} to {clockLabel(b.endAt)}</Row>
        <Row k="Station">{b.station.name} ({b.branch.name})</Row>
        <Row k="Customer">{b.user ? `${b.user.name ?? 'No name'}, ${b.user.phone}` : (b.customerPhone ?? '—')}</Row>
        <Row k="Total">{rupees(b.total)}{Number(b.couponDiscount) > 0 && ` (coupon ${b.coupon?.code} −${rupees(b.couponDiscount)})`}</Row>
        <Row k="Paid / refunded">{rupees(b.amountPaid)} / {rupees(b.amountRefunded)}</Row>
        {Number(b.outstanding) > 0 && <Row k="Outstanding"><span className="text-warning">{rupees(b.outstanding)}</span></Row>}
        {b.notes && <Row k="Notes">{b.notes}</Row>}
        {b.cancelReason && <Row k="Cancelled">{b.cancelReason}</Row>}
      </dl>

      <div className="bk-actions">
      <div className="bk-actions-part">
        {collectable && can('pos:operate') && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gold-400/40 px-3 py-2"><span className="text-sm">Collect <strong>{rupees(b.outstanding)}</strong></span><QuickCollect bookingId={b.id} due={b.outstanding} label={b.bookingNumber} onDone={() => done()} /></div>}
        <Button size="sm" variant="glass" onClick={() => void openPdf(`/api/v1/admin/bookings/${b.id}/receipt`)}>Receipt</Button>
      </div>
      {can('booking:manage') && (
        <div className="bk-actions-part">
          {holding && <Button size="sm" disabled={simple.isPending} onClick={() => void confirmUnpaid()}>Confirm (pay at cafe)</Button>}
          {startable && can('session:operate') && <Button size="sm" disabled={start.isPending} onClick={() => start.mutate()}>Check in and start</Button>}
          {(holding || b.status === 'CONFIRMED') && <Button size="sm" variant="glass" onClick={() => setAction('reschedule')}>Reschedule</Button>}
          {['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'].includes(b.status) && can('pos:operate') && <Button size="sm" variant="glass" onClick={() => setCollect(true)}>Bill / discount / invoice</Button>}
          {live && <Button size="sm" variant="glass" onClick={() => setAction('extend')}>Extend</Button>}
          {(holding || b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && <Button size="sm" variant="ghost" onClick={() => setAction('cancel')}>Cancel booking</Button>}
          {b.status === 'CONFIRMED' && new Date(b.startAt) < new Date() && <Button size="sm" variant="ghost" disabled={simple.isPending} onClick={() => void noShow()}>Mark no-show</Button>}
          {can('booking:refund') && Number(b.refundable) > 0 && b.payments.some((p) => ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status)) && <Button size="sm" variant="ghost" onClick={() => setAction('refund')}>Refund</Button>}
        </div>
      )}
      </div>
      {action === 'cancel' && <CancelForm b={b} onDone={done} />}
      {action === 'extend' && <ExtendForm id={id} onDone={done} />}
      {action === 'refund' && <RefundForm b={b} onDone={done} />}
      {action === 'reschedule' && <RescheduleForm b={b} onDone={done} />}
      <BillDialog target={collect ? { bookingId: b.id } : null} onClose={() => { setCollect(false); done(); }} />

      {b.orders.length > 0 && (
        <Card className="bk-panel p-4">
          <h4 className="mb-2 text-sm font-semibold">Food pre-order</h4>
          {b.orders.map((o) => (
            <div key={o.orderNumber} className="text-sm">
              <p className="text-muted">{o.orderNumber}, {o.status.toLowerCase()}</p>
              <ul>{o.orderItems.map((i, n) => <li key={n}>{i.quantity} × {i.nameSnapshot} <span className="text-muted">{rupees(i.lineTotal)}</span></li>)}</ul>
            </div>
          ))}
        </Card>
      )}

      <Card className="bk-panel p-4">
        <h4 className="mb-2 text-sm font-semibold">Payments</h4>
        {b.payments.length === 0 ? <p className="text-sm text-muted">No payments yet.</p> : (
          <ul className="space-y-3 text-sm">
            {b.payments.map((p) => (
              <li key={p.id}>
                <div className="flex items-center justify-between gap-3">
                  <span>{METHOD_LABEL[p.method] ?? p.method} {rupees(p.amount)} <Badge tone={p.status === 'CAPTURED' ? 'success' : p.status === 'FAILED' ? 'danger' : 'muted'}>{p.status.toLowerCase().replace('_', ' ')}</Badge></span>
                  {p.provider === 'RAZORPAY' && !['CAPTURED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(p.status) && can('finance:view') && <Button size="sm" variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate(p.id)}>Check with Razorpay</Button>}
                </div>
                <p className="text-xs text-muted">{[p.capturedAt ? fmtDateTime(p.capturedAt) : null, p.reference ?? p.providerPaymentId, p.provider === 'RAZORPAY' ? 'paid online' : p.receivedByName ? `collected by ${p.receivedByName}` : null].filter(Boolean).join(' · ')}</p>
                {p.paymentAttempts?.filter((a) => a.status === 'FAILED').map((a) => <p key={a.attemptNo} className="text-xs text-danger">Attempt {a.attemptNo}: {a.errorDescription ?? a.errorCode}</p>)}
              </li>
            ))}
          </ul>
        )}
        {b.refunds.length > 0 && (
          <ul className="mt-3 space-y-2 border-t border-line pt-3 text-sm">
            {b.refunds.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3">
                <span>Refund {rupees(r.amount)} <Badge tone={r.status === 'PROCESSED' ? 'success' : r.status === 'FAILED' ? 'danger' : 'warning'}>{r.status.toLowerCase()}</Badge><span className="block text-xs text-muted">{r.failureReason ?? r.reason}{r.initiatedByName ? ` · by ${r.initiatedByName}` : ''} · {fmtDateTime(r.createdAt)}</span></span>
                {r.status === 'FAILED' && can('booking:refund') && <Button size="sm" variant="ghost" disabled={retry.isPending} onClick={() => retry.mutate(r.id)}>Retry</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="bk-panel p-4">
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
  const confirm = useConfirm();
  const m = useMutation({ mutationFn: (v: object) => api.post(`/api/v1/admin/bookings/${b.id}/cancel`, v), onSuccess: onDone });
  const fe = apiFieldErrors(m.error);
  const submit = async (v: { reason: string; refundAmount: string; refundTo: string }) => {
    const refund = Number(v.refundAmount) > 0;
    if ((await confirm({ title: `Cancel ${b.bookingNumber}?`, body: refund ? `The slot is released and ${rupees(v.refundAmount)} is refunded (${v.refundTo === 'WALLET' ? 'to the wallet' : 'to the original method'}).` : 'The slot is released. No money is refunded.', confirmLabel: 'Cancel booking' })).ok) m.mutate(v);
  };
  return (
    <form className="space-y-3 rounded-2xl border border-line p-4" onSubmit={handleSubmit((v) => void submit(v))} noValidate>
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
  const { register, handleSubmit, watch } = useForm({ defaultValues: { paymentId: paid[0]?.id ?? '', amount: '', reason: '', refundTo: 'ORIGINAL' } });
  const [wPayment, wAmount, wReason] = watch(['paymentId', 'amount', 'reason']);
  const picked = paid.find((p) => p.id === wPayment);
  const refundable = picked ? Number(picked.amount) - Number(picked.amountRefunded) : 0;
  const amountNum = Number(wAmount);
  const notReady = !(amountNum > 0) ? 'Enter the amount to refund.' : amountNum > refundable + 0.001 ? `At most ${rupees(refundable)} can be refunded from this payment.` : wReason.trim().length < 3 ? 'Write the reason (at least 3 letters).' : null;
  const confirm = useConfirm();
  const m = useMutation({ mutationFn: (v: object) => api.post('/api/v1/admin/refunds', v, { 'Idempotency-Key': key }), onSuccess: onDone });
  const fe = apiFieldErrors(m.error);
  const submit = async (v: { amount: string; refundTo: string }) => {
    if ((await confirm({ title: `Refund ${rupees(v.amount || 0)}?`, body: `Recorded as a separate refund against the payment (${v.refundTo === 'WALLET' ? 'to the customer wallet' : 'to the original method'}); the original payment is kept.`, confirmLabel: 'Issue refund' })).ok) m.mutate(v);
  };
  return (
    <form className="space-y-3 rounded-2xl border border-line p-4" onSubmit={handleSubmit((v) => void submit(v))} noValidate>
      <Field label="Payment">{(ids) => <Select {...ids} {...register('paymentId')}>{paid.map((p) => <option key={p.id} value={p.id}>{METHOD_LABEL[p.method] ?? p.method} {rupees(p.amount)} (refundable {rupees(Number(p.amount) - Number(p.amountRefunded))})</option>)}</Select>}</Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount" error={fe.amount}>{(ids) => <Input {...ids} inputMode="decimal" {...register('amount')} />}</Field>
        <Field label="Refund to">{(ids) => <Select {...ids} {...register('refundTo')}><option value="ORIGINAL">Original payment method</option><option value="WALLET">Customer wallet (instant)</option></Select>}</Field>
      </div>
      <Field label="Reason" error={fe.reason}>{(ids) => <Input {...ids} {...register('reason')} />}</Field>
      <SaveBar saving={m.isPending} error={m.error} label="Issue refund" disabled={Boolean(notReady)} hint={notReady ?? undefined} />
    </form>
  );
}

interface OfficeQuote {
  customer: { id: string; name: string | null; phone: string; walletBalance: string } | null;
  lines: Array<{ stationId: string; stationName: string; consoleType: string; startAt: string; endAt: string; subtotal: string; membershipDiscount: string; couponDiscount: string; total: string }>;
  coupon: { status: string; message?: string };
  /** The customer's game pass / membership hours (null when they have none running). */
  membership: { name: string; hoursRemaining: string; availableMinutes: number; minutesCovered: number; hoursValue: string } | null;
  gross: string;
  discount: string;
  total: string;
  advancePercent: number;
  advanceSuggested: string;
  staffDiscountLimitPercent: number;
  food: Array<{ menuItemId: string; name: string; unitPrice: string; quantity: number; lineTotal: string }>;
  gamingAmount: string;
  snacksAmount: string;
}
interface OfficeResult { id: string; bookingNumber: string; total: string; collected: string; change: string; paymentError: string | null; bookings: Array<{ id: string; bookingNumber: string; stationName: string; startAt?: string; endAt?: string; total: string; paid: string; outstanding: string; paymentStatus: string }> }
interface DeskCustomer { id: string; name: string | null; phone: string; status: string }
type Verify = { result: 'FOUND' | 'NOT_FOUND' | 'NAME_MISMATCH' | 'BLOCKED'; customer: DeskCustomer | null };
/** The customer the booking is for, chosen in the first step (kept for the whole booking). */
export interface ChosenCustomer { id: string; name: string; phone: string; isNew: boolean }

/** "1 hr", "1 hr 30 min", "45 min". */
const durLabel = (min: number) => { const h = Math.floor(min / 60), m = min % 60; return [h ? `${h} hr` : '', m ? `${m} min` : ''].filter(Boolean).join(' '); };
const clockLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
const cleanName = (v: string) => v.trim().replace(/\s+/g, ' ');

/**
 * New booking, step 1: name + mobile, then CONTINUE checks the customer database (nothing is saved).
 *  - found (same mobile and name)  → "Existing Customer Found Successfully!" → CHOOSE SETUP
 *  - not found                     → NEW CUSTOMER saves the same name + mobile once → CHOOSE SETUP
 *  - mobile belongs to another name, or the customer is blocked → explained; nothing is created.
 * Editing either field clears the result, so CHOOSE SETUP always matches what is on screen.
 */
function CustomerStep({ initial, onChosen }: { initial: { name: string; phone: string } | null; onChosen: (c: ChosenCustomer) => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [tried, setTried] = useState(false);
  const [verified, setVerified] = useState<Verify | null>(null);
  const [registered, setRegistered] = useState<DeskCustomer | null>(null);
  const nameOk = cleanName(name).length >= 2;
  const phoneOk = isMobile(phone);
  const reset = () => { setVerified(null); setRegistered(null); verify.reset(); register.reset(); };
  const verify = useMutation({ mutationFn: () => api.post<Verify>('/api/v1/admin/customers-verify', { name: cleanName(name), phone }), onSuccess: setVerified });
  const register = useMutation({ mutationFn: () => api.post<DeskCustomer>('/api/v1/admin/customers-register', { name: cleanName(name), phone }), onSuccess: setRegistered });
  const chosen = registered ?? (verified?.result === 'FOUND' ? verified.customer : null);
  const go = () => chosen && onChosen({ id: chosen.id, name: chosen.name ?? cleanName(name), phone, isNew: Boolean(registered) });
  const other = verified?.customer;

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (chosen) go();
        else if (!verified && nameOk && phoneOk) verify.mutate();
      }}
    >
      <p className="text-sm text-muted">Enter the customer's name and mobile number, then press Continue to check if they are already registered.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer name" error={tried && !nameOk ? 'Enter the customer name' : undefined}>
          {(ids) => <Input {...ids} autoFocus autoComplete="off" maxLength={120} value={name} disabled={Boolean(registered)} onChange={(e) => { setName(e.target.value); reset(); }} placeholder="e.g. Arun Kumar" />}
        </Field>
        <Field label="Mobile number" error={tried && !phoneOk ? MOBILE_ERROR : mobileHint(phone)}>
          {(ids) => <Input {...ids} {...MOBILE_INPUT} value={phone} disabled={Boolean(registered)} onChange={(e) => { setPhone(mobileDigits(e.target.value)); reset(); }} />}
        </Field>
      </div>

      {verify.error && <Alert>{errText(verify.error)}</Alert>}

      {registered ? (
        <div className="cust-status is-ok" role="status">
          <span className="cust-status-icon" aria-hidden>✓</span>
          <div className="min-w-0">
            <p className="cust-status-title">New Customer Added Successfully!</p>
            <p className="cust-status-text">{registered.name} · {mobileDigits(registered.phone)}</p>
          </div>
        </div>
      ) : verified?.result === 'FOUND' && other ? (
        <div className="cust-status is-ok" role="status">
          <span className="cust-status-icon" aria-hidden>✓</span>
          <div className="min-w-0">
            <p className="cust-status-title">Existing Customer Found Successfully!</p>
            <p className="cust-status-text">{other.name ?? cleanName(name)} · {mobileDigits(other.phone)}</p>
          </div>
        </div>
      ) : verified?.result === 'NOT_FOUND' ? (
        <div className="cust-status is-new" role="status">
          <span className="cust-status-icon" aria-hidden>+</span>
          <div className="min-w-0">
            <p className="cust-status-title">Customer Not Found. Please Register as a New Customer.</p>
            <p className="cust-status-text">{cleanName(name)} · {phone} will be saved as a new customer.</p>
            {register.error && <p className="cust-status-error" role="alert">{errText(register.error)}</p>}
          </div>
        </div>
      ) : verified?.result === 'NAME_MISMATCH' && other ? (
        <Alert tone="warning">
          This mobile number is already registered as <strong>{other.name}</strong>, not “{cleanName(name)}”. Please verify the customer details: check the name and number with the customer and correct them.
        </Alert>
      ) : verified?.result === 'BLOCKED' ? (
        <Alert>This customer ({other?.name ?? phone}) is blocked and cannot book. Ask a manager.</Alert>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2">
        {chosen ? (
          <Button type="submit" autoFocus>CHOOSE SETUP</Button>
        ) : verified?.result === 'NOT_FOUND' ? (
          <Button type="button" disabled={register.isPending} onClick={() => register.mutate()}>{register.isPending ? <><Spinner /> Saving…</> : 'NEW CUSTOMER'}</Button>
        ) : (
          <Button type="submit" disabled={verify.isPending || Boolean(verified)}>{verify.isPending ? <><Spinner /> Checking…</> : 'CONTINUE'}</Button>
        )}
      </div>
    </form>
  );
}

const pill = (on: boolean) => `cursor-pointer select-none rounded-full border px-3 py-1.5 text-sm transition-colors ${on ? 'border-gold-400 bg-gold-400/15 text-gold-200' : 'border-line text-muted hover:border-gold-400/50 hover:text-ink'}`;

/**
 * Front-office booking wizard: Customer → Setup → Date & Time → Duration → Payment → Confirmation.
 * One active setup per booking (no game step). Availability is Setup + Date + Start + Duration, from the same day
 * schedule the customer website uses (live via realtime). The API re-checks everything on Confirm (free slot on the
 * database's unique slot grid, limits, cash drawer, references) and the Idempotency-Key stops a double submit.
 */
function NewBooking({ onDone, onPaid, onBooked }: { onDone: (id: string) => void; onPaid?: () => void; onBooked?: (r: OfficeResult) => void }) {
  const { can } = useAuth();
  const canPay = can('pos:operate');
  const stations = useQuery({ queryKey: ['stations-all'], queryFn: () => api.get<StationRow[]>('/api/v1/admin/stations?pageSize=100') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<{ booking: { slotIncrementMinutes: number; minBookingMinutes: number; maxBookingMinutes: number } }>('/api/v1/admin/settings') });
  const today = localDate();
  const [f, setF] = useState({ phone: readBookingDraft()?.customer.phone ?? '', name: readBookingDraft()?.customer.name ?? '', date: ((d) => (d && d >= today ? d : today))(readBookingDraft()?.date), startTime: '', durationMinutes: 60, players: 1, couponCode: '', notes: '' });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  // Back from Setup management ("Book this setup"): the customer and setup chosen there, used once.
  const [draft] = useState(() => { const d = readBookingDraft(); return d?.setupId ? d : null; });
  useEffect(() => { clearBookingDraft(); }, []);
  const [customer, setCustomer] = useState<ChosenCustomer | null>(draft?.customer ?? null);
  const navigate = useNavigate();
  /** Step 2 is the Setup management page itself: remember the customer and go there to pick a setup. */
  const toSetupPage = useCallback((c: ChosenCustomer) => { saveBookingDraft({ customer: c }); navigate('/stations?book=1'); }, [navigate]);
  const chooseCustomer = useCallback((c: ChosenCustomer) => { setF((x) => ({ ...x, phone: c.phone, name: c.name })); toSetupPage(c); }, [toSetupPage]);
  const [picked, setPicked] = useState<string[]>(draft?.setupId ? [draft.setupId] : []);
  const [more, setMore] = useState(false);
  const [stage, setStage] = useState<WizStage>('when');
  /** More sessions for the same customer on the same setup and day (the first one is f.startTime / f.durationMinutes). */
  const [extra, setExtra] = useState<Win[]>([]);
  // Same day plan as the seat map (shared cache, refreshed live): used to block durations that overlap a booking.
  const sched = useQuery({ queryKey: ['desk-schedule', f.date], queryFn: () => api.get<DaySchedule>(`/api/v1/public/schedule?date=${f.date}`), enabled: /^\d{4}-\d{2}-\d{2}$/.test(f.date), refetchInterval: 30_000, retry: false });
  /** Tapped a booked seat: that hour and the other setups free then. */
  const [taken, setTaken] = useState<{ minute: number; options: Array<{ id: string; name: string }> } | null>(null);
  const [disc, setDisc] = useState({ on: false, type: 'PERCENT' as 'PERCENT' | 'AMOUNT', value: '', reason: '' });
  /** Pay for the time with the customer's game pass hours (the hours come off the pass when booked). */
  const [useHours, setUseHours] = useState(false);
  const [tenders, setTenders] = useState<Tender[] | null>(null);
  const [key, setKey] = useState(newKey);
  const [tried, setTried] = useState(false);
  const [created, setCreated] = useState<OfficeResult | null>(null);
  const toast = useToast();
  const [snacks, setSnacks] = useState<SnackCart>({});
  const [snackOpen, setSnackOpen] = useState(false);
  const [payMode, setPayMode] = useState<'CASH' | 'OTHER'>('CASH');
  const food = Object.entries(snacks).filter(([, n]) => n > 0).map(([menuItemId, quantity]) => ({ menuItemId, quantity }));

  const step = settings.data?.booking.slotIncrementMinutes ?? 30;
  useEffect(() => {
    setF((x) => ({ ...x, durationMinutes: settings.data ? Math.max(settings.data.booking.minBookingMinutes, 60) : x.durationMinutes }));
  }, [settings.data, step]);
  // Time length (30 minutes / 1 hour), picked before the slots: it sets the seat size of the slot map.
  const canHalf = step <= 30 && (settings.data?.booking.minBookingMinutes ?? 60) <= 30;
  const [tooLong, setTooLong] = useState(false);

  const active = stations.data?.filter((s) => s.isActive) ?? [];
  const primary = active.find((s) => s.id === picked[0]);
  /** Seat size comes from the setup itself (Setup management → Slot length): 30-minute or 1-hour slots. */
  /** Default time length of a setup (Setup management → Slot length); staff can switch it, like the customer site. */
  const slotOf = (s: StationRow | undefined): 30 | 60 => (canHalf ? setupSlotMinutes(s) : 60);
  // Time length picked after the date: 30 minutes or 1 hour; it sets how the slots are split. null = the setup's default.
  const [lenPick, setLenPick] = useState<{ setup: string; len: 30 | 60 } | null>(null);
  const cell: 30 | 60 = canHalf && lenPick && lenPick.setup === picked[0] ? lenPick.len : slotOf(primary);
  /** The smallest limit among the picked stations, so every station in a group can take that many players. */
  // Player buttons: the group sizes on the price list (Pricing); 5 shows only once a 5-person price exists.
  const sizes = usePlayerSizes();
  useEffect(() => { if (!sizes.includes(f.players)) setF((x) => ({ ...x, players: sizes[0] ?? 1 })); }, [sizes, f.players]);

  const discount = disc.on && Number(disc.value) > 0 && disc.reason.trim().length >= 3 ? { type: disc.type, value: Number(disc.value).toFixed(2), reason: disc.reason.trim() } : null;
  const startMinute = hhmmToMinutes(f.startTime || '00:00');
  const slot = { date: f.date, startMinute, durationMinutes: f.durationMinutes, players: f.players };
  // Live price: re-quoted (debounced) whenever games, time, players, coupon, discount or customer change.
  const extraWindows = extra.map((w) => ({ startMinute: w.start, durationMinutes: w.duration }));
  const quoteBody = picked.length && f.startTime ? JSON.stringify({ ...slot, ...(extra.length ? { extraWindows } : {}), stationIds: picked, ...(f.couponCode.trim() ? { couponCode: f.couponCode.trim() } : {}), ...(isMobile(f.phone) ? { customerPhone: f.phone } : {}), discount, ...(food.length ? { food } : {}), ...(useHours ? { useMembershipHours: true } : {}) }) : null;
  const [quoteKey, setQuoteKey] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQuoteKey(quoteBody), 350);
    return () => clearTimeout(t);
  }, [quoteBody]);
  const quoteQ = useQuery({ queryKey: ['office-quote', quoteKey], queryFn: () => api.post<OfficeQuote>('/api/v1/admin/bookings/office-quote', JSON.parse(quoteKey!)), enabled: Boolean(quoteKey), retry: false, placeholderData: (prev) => prev });
  const quote = quoteKey && quoteKey === quoteBody ? quoteQ.data ?? null : null;
  const pricing = Boolean(quoteBody) && (quoteKey !== quoteBody || quoteQ.isFetching);

  const totalPaise = quote ? Math.round(Number(quote.total) * 100) : 0;
  const cashPaise = totalPaise;
  const cashMode = canPay && payMode === 'CASH';
  const payTenders: Tender[] | null = !canPay ? null : cashMode ? (cashPaise > 0 ? [{ method: 'CASH', amount: (cashPaise / 100).toFixed(2), reference: '', tendered: '' }] : null) : tenders;

  const m = useMutation({
    mutationFn: () =>
      api.post<OfficeResult>(
        '/api/v1/admin/bookings',
        {
          stationId: picked[0],
          ...slot,
          ...(extra.length ? { extraWindows } : {}),
          extraStationIds: picked.slice(1),
          customerPhone: f.phone,
          ...(customer ? { customerId: customer.id } : {}),
          ...(f.name.trim() ? { customerName: f.name.trim() } : {}),
          ...(f.couponCode.trim() ? { couponCode: f.couponCode.trim() } : {}),
          ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
          discount,
          ...(food.length ? { food } : {}),
          ...(useHours ? { useMembershipHours: true } : {}),
          payments: payTenders ? tendersPayload(payTenders) : [],
        },
        { 'Idempotency-Key': key },
      ),
    onSuccess: (r) => {
      onBooked?.(r);
      const receipt = <button type="button" className="adm-toast-link" onClick={() => void openPdf(`/api/v1/admin/bookings/${r.id}/receipt`)}>Print receipt</button>;
      if (cashMode && !r.paymentError && Number(r.collected) > 0) {
        const left = Math.max(0, Number(r.total) - Number(r.collected));
        toast(left <= 0.004
          ? { title: 'Booking Confirmed! Full Payment Received Successfully.', body: <>{r.bookings.map((x) => x.bookingNumber).join(', ')} · {rupees(r.collected)} cash · Status: PAID{receipt}</>, ms: 12000 }
          : { title: `Partial Payment Received Successfully! Remaining Balance: ${rupees(left)}.`, body: <>{r.bookings.map((x) => x.bookingNumber).join(', ')} · {rupees(r.collected)} cash of {rupees(r.total)} · Status: PARTIALLY PAID{receipt}</>, tone: 'warning', ms: 12000 });
      }
      setCreated(r);
      toast(Number(r.collected) > 0
        ? { title: `Booking confirmed · ${rupees(r.collected)} collected`, body: <>{r.bookings.map((x) => x.bookingNumber).join(', ')}{Number(r.change) > 0 && <strong className="mt-1 block text-base text-emerald-300">Give back {rupees(r.change)} change</strong>}</> }
        : { title: 'Booking confirmed', body: <>{r.bookings.map((x) => x.bookingNumber).join(', ')} · unpaid {rupees(r.total)}</>, tone: r.paymentError ? 'warning' : 'success' });
    },
    onError: () => setKey(newKey()),
  });
  const fe = apiFieldErrors(m.error ?? quoteQ.error);

  const paySum = payTenders ? tendersPayload(payTenders).reduce((s, t) => s + Number(t.amount), 0) : 0;
  const problems = [
    !isMobile(f.phone) && 'customer mobile',
    !picked.length && 'a setup',
    !f.startTime && 'start time',
    !quote && !pricing && quoteBody && 'a free slot',
  ].filter(Boolean) as string[];
  const payProblem = cashMode
    ? null
    : tenders && (!paySum ? 'Enter the amount' : tendersMissingReference(tenders) ? 'Enter the UTR for UPI / bank' : quote && paySum > Number(quote.total) + 0.001 ? 'Amount is more than the total' : null);
  const ready = !problems.length && quote && !pricing && !payProblem;

  if (!customer && !created) return <CustomerStep initial={f.phone ? { name: f.name, phone: f.phone } : null} onChosen={chooseCustomer} />;

  if (created) {
    return (
      <div className="nb-done py-6">
        <span className="nb-done-tick" aria-hidden>✓</span>
        <h3 className="nb-title">Booking confirmed</h3>
        <ul className="mx-auto mt-3 max-w-md space-y-1 text-left text-sm">
          {created.bookings.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-2">
              <span><strong>{b.bookingNumber}</strong> · {b.stationName}{b.startAt ? ` · ${clockLabel(b.startAt)}–${clockLabel(b.endAt!)}` : ''} · {rupees(b.total)}</span>
              <PaymentStatusBadge status={b.paymentStatus} />
            </li>
          ))}
        </ul>
        {Number(created.collected) > 0 && <p className="mt-2 text-muted">Collected {rupees(created.collected)}{Number(created.change) > 0 ? <> · <strong className="text-emerald-300">give change {rupees(created.change)}</strong></> : ''}</p>}
        {created.paymentError && <Alert tone="warning" className="mt-3">The booking is saved, but the payment was not recorded: {created.paymentError}. Collect it from the booking.</Alert>}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button variant="glass" onClick={() => void openPdf(`/api/v1/admin/bookings/${created.id}/receipt`)}>Print receipt</Button>
          <Button variant="ghost" onClick={() => onDone(created.id)}>Open booking</Button>
          {onPaid && <Button onClick={onPaid}>Done</Button>}
        </div>
      </div>
    );
  }

  const setup = primary;
  const startMin = f.startTime ? hhmmToMinutes(f.startTime) : null;
  const liveSetup = sched.data?.stations.find((s) => s.id === picked[0]);
  /** The whole window [from, from+len) is free on the chosen setup: open hours, no booking, no maintenance. */
  const fits = (from: number, len: number) => !liveSetup || (liveSetup.operational
    && liveSetup.hours.some((h) => from >= h.open && from + len <= h.close)
    && !liveSetup.busy.some((b) => b < from + len && b + 15 > from)
    && !liveSetup.maintenance.some((x) => x.from < from + len && x.to > from));
  /** Every selected session, earliest first (one customer can take several separate times on this setup). */
  const wins: Win[] = sortWins([...(startMin === null ? [] : [{ start: startMin, duration: f.durationMinutes }]), ...extra]);
  const applyWins = (ws: Win[]) => {
    const sorted = sortWins(ws);
    const [first, ...rest] = sorted;
    setF((x) => ({ ...x, startTime: first ? minutesToHhmm(first.start) : '', durationMinutes: first ? first.duration : x.durationMinutes }));
    setExtra(rest);
  };
  /** Longest single session: 4 hours (same as the customer website). */
  const maxLen = Math.min(settings.data?.booking.maxBookingMinutes ?? 240, 240);
  /** Tap a seat: free → add that seat (joined to a session next to it); selected → take that seat out. */
  const tapSeat = (mm: number) => {
    setTaken(null);
    const nextWins = toggleSeat(wins, mm, cell);
    if (nextWins.some((w) => w.duration > maxLen)) { setTooLong(true); return; }
    setTooLong(false);
    applyWins(nextWins);
  };
  /** A length for session i: free on the setup and not running into the next selected session. */
  const lenOk = (i: number, d: number) => { const w = wins[i]!; const nextW = wins[i + 1]; return fits(w.start, d) && (!nextW || w.start + d <= nextW.start); };
  const removeWin = (i: number) => applyWins(wins.filter((_, j) => j !== i));
  const allLensOk = wins.length > 0 && wins.every((w, i) => lenOk(i, w.duration));
  const winLabel = (w: Win) => `${to12h(minutesToHhmm(w.start % 1440))} – ${to12h(minutesToHhmm((w.start + w.duration) % 1440))}`;
  const totalMinutes = wins.reduce((n, w) => n + w.duration, 0);

  const quoteError = quoteQ.error && quoteKey === quoteBody ? quoteQ.error : null;
  const collecting = cashMode ? totalPaise / 100 : payTenders ? paySum : 0;
  const payStatus = !quote ? null : Number(quote.total) <= 0 || collecting >= Number(quote.total) - 0.004 ? 'PAID' : collecting > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
  const payStatusLabel = { PAID: 'Paid', PARTIALLY_PAID: 'Partially paid', UNPAID: 'Unpaid (pay later)' } as const;
  const payMethodLabel = quote && Number(quote.total) <= 0 && quote.membership?.minutesCovered ? 'Game pass hours' : !canPay ? 'Collect at the desk' : cashMode ? 'Cash' : payTenders?.length ? [...new Set(payTenders.map((t) => METHOD_LABEL[t.method] ?? t.method))].join(' + ') : 'Pay later';

  const canGo: Record<WizStage, boolean> = {
    setup: Boolean(setup),
    when: Boolean(setup && wins.length),
    duration: Boolean(setup && wins.length && quote && !pricing && !quoteError && allLensOk),
    pay: Boolean(quote && !pricing && !payProblem),
    review: Boolean(ready),
  };
  const at = WIZ.indexOf(stage);
  const go = (to: WizStage) => { m.reset(); if (to === 'setup') { if (customer) toSetupPage(customer); return; } setStage(to); };
  const next = () => { setTried(true); if (canGo[stage] && at < WIZ.length - 1) { setTried(false); go(WIZ[at + 1]!); } };
  const back = () => (at > 0 ? go(WIZ[at - 1]!) : setCustomer(null));
  // Steps the admin can jump back to: everything before the current one (and forward only through valid steps).
  const reachable = (i: number) => i <= at || WIZ.slice(0, i).every((k) => canGo[k]);

  return (
    <form className="nbw" noValidate onSubmit={(e) => { e.preventDefault(); if (stage !== 'review') return next(); setTried(true); if (ready) m.mutate(); }}>
      <ol className="nbw-progress" aria-label="Booking steps">
        <li className="is-done"><button type="button" onClick={() => setCustomer(null)}><span className="nbw-dot">✓</span><span className="nbw-lbl">Customer</span></button></li>
        {WIZ.map((k, i) => (
          <li key={k} className={i < at ? 'is-done' : i === at ? 'is-on' : ''} aria-current={i === at ? 'step' : undefined}>
            <button type="button" disabled={!reachable(i)} onClick={() => go(k)}>
              <span className="nbw-dot">{i < at ? '✓' : i + 2}</span>
              <span className="nbw-lbl">{WIZ_LABEL[k]}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="nbw-cust">
        <span><strong>{customer?.name}</strong> · {customer?.phone}</span>
        <Badge tone={customer?.isNew ? 'brand' : 'success'}>{customer?.isNew ? 'New customer' : 'Existing customer'}</Badge>
        <button type="button" className="ml-auto text-sm text-gold-300 underline-offset-4 hover:underline" onClick={() => setCustomer(null)}>Change customer</button>
      </div>
      {fe.customerPhone && <p className="text-sm text-danger">{fe.customerPhone}</p>}

      <div className="nbw-body">
        {stage === 'when' && !setup && (
          <p className="text-sm text-muted">{stations.isPending ? 'Loading setup…' : <>This setup is not available now. <button type="button" className="font-semibold text-gold-300 underline" onClick={() => go('setup')}>Choose another setup</button></>}</p>
        )}
        {stage === 'when' && setup && (
          <section aria-label="Date and time" className="space-y-3">
            <h3 className="nbw-h">{setup.name} · date &amp; start time <button type="button" className="ml-2 text-xs font-semibold normal-case tracking-normal text-gold-300 underline-offset-4 hover:underline" onClick={() => go('setup')}>Change setup</button></h3>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <Field label="Date" error={fe.date}>{(ids) => <Input {...ids} type="date" className="w-48" min={today} value={f.date} onChange={(e) => { if (e.target.value && e.target.value >= today) { setTaken(null); setF((x) => ({ ...x, date: e.target.value, startTime: '' })); setExtra([]); } }} />}</Field>
            </div>
            {canHalf && (
              <div>
                <p className="mb-2 text-sm font-medium">Time</p>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Time length">
                  {([30, 60] as const).map((l) => (
                    <button key={l} type="button" role="radio" aria-checked={cell === l} className={`${pill(cell === l)} min-w-[7.5rem]`}
                      onClick={() => { if (l === cell) return; setLenPick({ setup: picked[0] ?? '', len: l }); setTaken(null); setTooLong(false); applyWins([]); }}>
                      {l === 30 ? '30 minutes' : '1 hour'}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="text-sm font-medium">{cell === 30 ? '30-minute' : '1-hour'} slots</p>
            <SlotSeats date={f.date} stationIds={picked} start={null} duration={0} windows={wins} cell={cell} onPick={tapSeat} onBooked={(minute, options) => setTaken({ minute, options })} />
            {tooLong && <p className="text-sm text-warning" role="alert">One session can be up to 4 hours. Tap a separate time to add another session.</p>}
            {wins.length > 0 && (
              <div className="nbw-wins" aria-live="polite">
                <span className="nbw-wins-title">{wins.length === 1 ? '1 session' : `${wins.length} sessions`} · {durLabel(totalMinutes)}</span>
                {wins.map((w, i) => (
                  <span key={w.start} className="nbw-win">{winLabel(w)}<button type="button" aria-label={`Remove ${winLabel(w)}`} onClick={() => removeWin(i)}>✕</button></span>
                ))}
              </div>
            )}
            {taken && (
              <div className="nb-taken" role="alert">
                <p>{taken.options.length ? `This time slot is already booked. Please select another setup (${taken.options.slice(0, 3).map((o) => o.name).join(' or ')}).` : 'This time slot is already booked. No other setups are available for the selected time. Please choose another time.'}</p>
                {taken.options.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {taken.options.map((o) => (
                      <button key={o.id} type="button" className={pill(false)} onClick={() => { const c = cell; setLenPick({ setup: o.id, len: c }); setPicked([o.id]); setTaken(null); setTooLong(false); applyWins([{ start: Math.floor(taken.minute / c) * c, duration: c }]); }}>Book {o.name} at {to12h(minutesToHhmm(taken.minute))}</button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {(fe.startMinute || (tried && !f.startTime)) && <p className="text-sm text-danger">{fe.startMinute ?? 'Tap a green seat to pick a time'}</p>}
          </section>
        )}

        {stage === 'duration' && setup && wins.length > 0 && (
          <section aria-label="Players and total" className="space-y-4">
            <h3 className="nbw-h">Players &amp; total</h3>
            <PlayerPicker label="Players" value={f.players} options={sizes} error={fe.players} onChange={(n) => set('players', n)} />
            {wins.map((w, i) => (
              <div key={w.start} className="nbw-sess">
                <div className="nbw-sess-head">
                  <strong>{wins.length > 1 ? `Session ${i + 1}` : 'Session'}</strong>
                  <span>{winLabel(w)} · {durLabel(w.duration)}</span>
                  {wins.length > 1 && <button type="button" onClick={() => removeWin(i)}>Remove</button>}
                </div>
              </div>
            ))}
            {fe.durationMinutes && <p className="text-sm text-danger">{fe.durationMinutes}</p>}
            {fe.extraWindows && <p className="text-sm text-danger">{fe.extraWindows}</p>}
            <div className="nbw-time">
              <div><span>Sessions</span><strong>{wins.length}</strong></div>
              <div><span>First start</span><strong>{to12h(minutesToHhmm(wins[0]!.start))}</strong></div>
              <div><span>Last end</span><strong>{to12h(minutesToHhmm((wins[wins.length - 1]!.start + wins[wins.length - 1]!.duration) % 1440))}</strong></div>
              <div><span>Total time</span><strong>{durLabel(totalMinutes)}</strong></div>
            </div>
            <div aria-live="polite">
              {quoteError ? (
                <Alert>{errText(quoteError)}</Alert>
              ) : !quote || pricing ? (
                <p className="text-sm text-muted"><Spinner /> Checking {setup.name} is free for every session…</p>
              ) : (
                <p className="nbw-ok">✓ {setup.name} is free for {wins.length === 1 ? winLabel(wins[0]!) : `all ${wins.length} sessions`} · {f.players} {f.players === 1 ? 'person' : 'persons'} · Total {rupees(quote.gamingAmount)}</p>
              )}
            </div>
          </section>
        )}

        {stage === 'pay' && (
          <section aria-label="Payment" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="nbw-h">Payment</h3>
              <Button type="button" variant="glass" size="sm" onClick={() => setSnackOpen(true)}>🍿 ADD SNACKS{food.length ? ` (${food.reduce((a, x) => a + x.quantity, 0)})` : ''}</Button>
            </div>
            <SnackPicker open={snackOpen} onClose={() => setSnackOpen(false)} cart={snacks} onChange={setSnacks} />
            {quote?.membership && (quote.membership.availableMinutes > 0 || useHours) && (
              <label className="nbw-pass">
                <input type="checkbox" checked={useHours} onChange={(e) => setUseHours(e.target.checked)} />
                <span>
                  <strong>🎮 Use {quote.membership.name} hours</strong>
                  <small>{Number(quote.membership.hoursRemaining)} h left on the pass{useHours && quote.membership.minutesCovered > 0 ? ` · covers ${durLabel(quote.membership.minutesCovered)} (−${rupees(quote.membership.hoursValue)}) · ${Math.max(0, Number(quote.membership.hoursRemaining) - quote.membership.minutesCovered / 60)} h left after this booking` : ''}</small>
                </span>
              </label>
            )}
            {canPay ? (
              <div className="space-y-3">
                <div role="radiogroup" aria-label="Payment method" className="grid max-w-xs grid-cols-2 gap-2">
                  <button type="button" role="radio" aria-checked={payMode === 'CASH'} className={`flex items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${payMode === 'CASH' ? 'border-gold-400 bg-gold-400/15 text-gold-200' : 'border-line text-muted hover:border-gold-400/50 hover:text-ink'}`} onClick={() => setPayMode('CASH')}><span aria-hidden className="text-base leading-none">💵</span>CASH</button>
                  <button type="button" role="radio" aria-checked={payMode === 'OTHER'} className={`flex items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${payMode === 'OTHER' ? 'border-gold-400 bg-gold-400/15 text-gold-200' : 'border-line text-muted hover:border-gold-400/50 hover:text-ink'}`} onClick={() => setPayMode('OTHER')}><span aria-hidden className="text-base leading-none">📱</span>UPI / Card / Later</button>
                </div>
                {payMode === 'OTHER' && <QuickPay due={quote?.total ?? '0.00'} advance={quote && quote.advanceSuggested !== quote.total ? quote.advanceSuggested : null} allowLater hideCash onChange={setTenders} />}
              </div>
            ) : (
              <p className="text-sm text-muted">The booking is confirmed unpaid; the front desk collects the payment.</p>
            )}
            {fe.payments && <p className="text-sm text-danger">{fe.payments}</p>}
            <button type="button" className="text-sm text-gold-300 underline-offset-4 hover:underline" onClick={() => setMore(!more)} aria-expanded={more}>{more ? '− Hide' : '+ Coupon, discount, notes'}</button>
            {more && (
              <div className="space-y-3 rounded-xl border border-line p-3">
                <Field label="Coupon code" error={fe.couponCode}>{(ids) => <Input {...ids} className="w-48 uppercase" value={f.couponCode} onChange={(e) => set('couponCode', e.target.value.toUpperCase())} />}</Field>
                {canPay && (
                  <div>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={disc.on} onChange={(e) => setDisc({ ...disc, on: e.target.checked })} /> Give a discount</label>
                    {disc.on && (
                      <div className="mt-2 flex flex-wrap items-end gap-2">
                        <div className="flex gap-1" role="radiogroup" aria-label="Discount type">
                          {(['PERCENT', 'AMOUNT'] as const).map((t) => <button key={t} type="button" role="radio" aria-checked={disc.type === t} className={pill(disc.type === t)} onClick={() => setDisc({ ...disc, type: t })}>{t === 'PERCENT' ? '%' : '₹'}</button>)}
                        </div>
                        <Input aria-label="Discount value" inputMode="decimal" className="w-24" value={disc.value} onChange={(e) => setDisc({ ...disc, value: e.target.value.replace(/[^\d.]/g, '') })} />
                        <Input aria-label="Discount reason" className="min-w-0 flex-1 sm:min-w-48" placeholder="Reason (required)" value={disc.reason} onChange={(e) => setDisc({ ...disc, reason: e.target.value })} />
                      </div>
                    )}
                    {fe.discount && <p className="mt-1 text-sm text-danger">{fe.discount}</p>}
                  </div>
                )}
                <Field label="Notes">{(ids) => <Textarea {...ids} rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} />}</Field>
              </div>
            )}
            {quote && (
              <div className="nbw-paybar">
                <span>Total <strong>{rupees(quote.total)}</strong></span>
                {payStatus && <PaymentStatusBadge status={payStatus} />}
              </div>
            )}
            {quote?.coupon.status === 'INVALID' && <Alert tone="warning">{quote.coupon.message}</Alert>}
            {tried && payProblem && <p className="text-sm text-amber-300">{payProblem}</p>}
          </section>
        )}

        {stage === 'review' && setup && (
          <section aria-label="Booking summary" className="nb-mission">
            <p className="nb-kicker">Booking summary</p>
            <dl className="nbw-sum">
              <div><dt>Customer</dt><dd>{customer?.name} · {customer?.phone}</dd></div>
              <div><dt>Setup</dt><dd>{setup.name} · {SETUP_TYPE_LABEL[setup.consoleType] ?? setup.consoleType}</dd></div>
              <div><dt>Date</dt><dd>{new Date(`${f.date}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</dd></div>
              <div><dt>{wins.length > 1 ? `Time (${wins.length} sessions)` : 'Time'}</dt><dd>{wins.map((w) => <span key={w.start} className="block">{winLabel(w)} ({durLabel(w.duration)})</span>)}</dd></div>
              <div><dt>Players</dt><dd>{f.players}</dd></div>
              <div><dt>Payment</dt><dd>{payMethodLabel}{collecting > 0 ? ` · ${rupees(collecting)} now` : ''}</dd></div>
              <div><dt>Payment status</dt><dd>{payStatus ? payStatusLabel[payStatus] : '…'}</dd></div>
            </dl>
            {quote && (
              <div className="nb-sum-amt mt-4">
                {quote.lines.length > 1
                  ? quote.lines.map((l) => <p key={l.startAt}><span>{clockLabel(l.startAt)} – {clockLabel(l.endAt)}</span><strong>{rupees(l.total)}</strong></p>)
                  : <p><span>Gaming ({rupees(setup.basePricePerHour)}/hr pricing)</span><strong>{rupees(Number(quote.gamingAmount) + (quote.membership?.minutesCovered ? Number(quote.membership.hoursValue) : 0))}</strong></p>}
                {quote.lines.length === 1 && quote.membership && quote.membership.minutesCovered > 0 && <p><span>Paid with {quote.membership.name} ({durLabel(quote.membership.minutesCovered)})</span><strong>−{rupees(quote.membership.hoursValue)}</strong></p>}
                {Number(quote.snacksAmount) > 0 && <p><span>Snacks ({quote.food.reduce((a, x) => a + x.quantity, 0)})</span><strong>{rupees(quote.snacksAmount)}</strong></p>}
                {Number(quote.discount) > 0 && <p><span>Discount</span><strong>−{rupees(quote.discount)}</strong></p>}
                <p className="nb-sum-total"><span>Total</span><strong>{rupees(quote.total)}</strong></p>
              </div>
            )}
            {quoteError && <Alert className="mt-3">{errText(quoteError)}</Alert>}
          </section>
        )}
      </div>

      {m.error && (
        <Alert>
          {errText(m.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => go('when')}>Pick another setup or time</button>
        </Alert>
      )}
      {stage === 'review' && tried && problems.length > 0 && <p className="text-sm text-amber-300">Still needed: {problems.join(', ')}.</p>}

      <div className="nbw-nav">
        <Button type="button" variant="ghost" onClick={back}>‹ Back</Button>
        {stage === 'review' ? (
          <button type="submit" className="nb-cta" disabled={m.isPending || pricing || !ready}>
            ▶ {m.isPending ? 'Confirming…' : pricing ? 'Updating price…' : `CONFIRM BOOKING${quote ? ` · ${rupees(quote.total)}` : ''}`}
          </button>
        ) : (
          <Button type="submit" disabled={!canGo[stage]}>Next: {WIZ_LABEL[WIZ[at + 1]!]} ›</Button>
        )}
      </div>
    </form>
  );
}

/** One selected session: minutes from local midnight. */
interface Win { start: number; duration: number }
const sortWins = (ws: Win[]) => [...ws].sort((a, b) => a.start - b.start);
/** Joins sessions that touch or overlap (2–3 PM + 3–4 PM → 2–4 PM). */
function mergeWins(ws: Win[]): Win[] {
  const out: Win[] = [];
  for (const w of sortWins(ws)) {
    const last = out[out.length - 1];
    if (last && last.start + last.duration >= w.start) last.duration = Math.max(last.duration, w.start + w.duration - last.start);
    else out.push({ ...w });
  }
  return out;
}
/** Seat tap (seats of `seat` minutes): a selected seat comes out of its session (splitting it if needed); a free seat is added and joined. */
function toggleSeat(ws: Win[], m: number, seat: number): Win[] {
  const hit = ws.find((w) => w.start < m + seat && w.start + w.duration > m);
  if (!hit) return ws.length >= 6 ? ws : mergeWins([...ws, { start: m, duration: seat }]);
  const end = hit.start + hit.duration;
  const parts = [
    { start: hit.start, duration: m - hit.start },
    { start: m + seat, duration: end - (m + seat) },
  ].filter((p) => p.duration >= seat);
  return sortWins([...ws.filter((w) => w !== hit), ...parts]);
}

type WizStage = 'setup' | 'when' | 'duration' | 'pay' | 'review';
const WIZ: WizStage[] = ['setup', 'when', 'duration', 'pay', 'review'];
const WIZ_LABEL: Record<WizStage, string> = { setup: 'Setup', when: 'Time & Slots', duration: 'Players & Total', pay: 'Payment', review: 'Confirmation' };

// ---------------------------------------------------------------- Payments
interface PaymentRow extends Payment {
  booking: { id: string; bookingNumber: string; source: string; customerName: string | null } | null;
  order: { id: string; orderNumber: string } | null;
  user: { name: string | null; phone: string } | null;
  refunds: Array<{ id: string; amount: string; status: string; failureReason: string | null }>;
  /** The membership plan or game pass a MEMBERSHIP payment bought. */
  plan: { name: string; isGamePass: boolean } | null;
}
interface Summary { gross: string; refunded: string; net: string; walletTopups: string; byProvider: Array<{ provider: string; count: number; amount: string }>; byMethod: Array<{ method: string; count: number; amount: string }> }
interface Reconcile { matched: number; recovered: string[]; missingLocally: string[]; amountMismatch: string[]; notCapturedAtRazorpay: string[]; checked: number }
interface Pending { rows: Array<{ id: string; bookingNumber: string; status: string; source: string; startAt: string; customerName: string | null; customerPhone: string | null; station: string; total: string; paid: string; outstanding: string; paymentStatus: string }>; count: number; outstanding: string }
interface RefundRow { id: string; amount: string; status: string; reason: string; failureReason: string | null; createdAt: string; processedAt: string | null; initiatedBy: string | null; payment: { method: string; provider: string; amount: string; booking: { id: string; bookingNumber: string; customerName: string | null } | null } }
interface StaffLite { id: string; name: string | null }

type PayTab = 'transactions' | 'pending' | 'refunds' | 'settlement';

export function PaymentsPage() {
  const { can } = useAuth();
  const [search, setSearch] = useSearchParams();
  const finance = can('finance:view');
  const tabs: Array<[PayTab, string]> = [...(finance ? [['transactions', 'Transactions'] as [PayTab, string]] : []), ['pending', 'Pending collection'], ...(finance ? [['refunds', 'Refunds'], ['settlement', 'Online settlement']] as Array<[PayTab, string]> : [])];
  const asked = search.get('tab') as PayTab | null;
  const tab: PayTab = asked && tabs.some(([k]) => k === asked) ? asked : tabs[0]![0];
  return (
    <section aria-label="Payments">
      <PageHeader title="Payments" />
      <div role="tablist" aria-label="Payments" className="mb-5 flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setSearch({ tab: k }, { replace: true })} className={`shrink-0 border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-gold-400 font-semibold text-gold-200' : 'border-transparent text-muted hover:text-ink'}`}>{l}</button>
        ))}
      </div>
      {tab === 'transactions' && <Transactions />}
      {tab === 'pending' && <PendingCollection />}
      {tab === 'refunds' && <RefundsList />}
      {tab === 'settlement' && <Settlement />}
    </section>
  );
}

function Transactions() {
  const [range, setRange] = useState<DateRange>(() => rangeFor('today'));
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [staff, setStaff] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const staffList = useQuery({ queryKey: ['staff-directory'], queryFn: () => api.get<StaffLite[]>('/api/v1/admin/staff-directory') });
  const summary = useQuery({ queryKey: ['payments-summary', range.from, range.to], queryFn: () => api.get<Summary>(`/api/v1/admin/payments/summary?from=${range.from}&to=${range.to}`) });
  const params = new URLSearchParams({ page: String(page), from: range.from, to: range.to, ...(method ? { method } : {}), ...(status ? { status } : {}), ...(staff ? { receivedById: staff } : {}), ...(q ? { q } : {}) });
  const list = useQuery({ queryKey: ['payments', params.toString()], queryFn: () => api.getPage<PaymentRow[]>(`/api/v1/admin/payments?${params}`) });
  useLiveQueries(['payment'], [['payments'], ['payments-summary']]);
  const reset = (fn: () => void) => { fn(); setPage(1); };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangeFilter value={range} onChange={(r) => reset(() => setRange(r))} />
      </div>
      {summary.error && <Alert className="mb-4">{errText(summary.error)}</Alert>}
      {summary.data && (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Collected" value={rupees(summary.data.gross)} />
            <StatCard label="Refunded" value={rupees(summary.data.refunded)} />
            <StatCard label="Net" value={rupees(summary.data.net)} tone="success" />
            <StatCard label="Wallet top-ups" value={rupees(summary.data.walletTopups)} hint="Counted again when spent" />
          </div>
          {summary.data.byMethod?.length > 0 && <p className="mb-5 text-sm text-muted">{summary.data.byMethod.map((m) => `${METHOD_LABEL[m.method] ?? m.method}: ${rupees(m.amount)} (${m.count})`).join(' · ')}</p>}
        </>
      )}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <FilterSelect label="Method" value={method} onChange={(v) => reset(() => setMethod(v))} options={[['', 'All'], ...Object.entries(METHOD_LABEL)]} className="w-40" />
        <FilterSelect label="Status" value={status} onChange={(v) => reset(() => setStatus(v))} options={[['', 'All'], ...['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'FAILED', 'CREATED'].map((s) => [s, s.toLowerCase().replace('_', ' ')] as [string, string])]} className="w-40" />
        <FilterSelect label="Collected by" value={staff} onChange={(v) => reset(() => setStaff(v))} options={[['', 'Anyone'], ...(staffList.data ?? []).map((s) => [s.id, s.name ?? 'Staff'] as [string, string])]} />
        <Field label="Search">{(ids) => <Input {...ids} placeholder="Booking, phone, UTR" value={q} onChange={(e) => reset(() => setQ(e.target.value))} />}</Field>
      </div>
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      <DataTable<PaymentRow>
        rows={list.data?.data}
        loading={list.isPending}
        empty="No payments match these filters."
        columns={[
          { header: 'Date', cell: (p) => when(p.capturedAt ?? p.createdAt) },
          { header: 'For', cell: (p) => (p.booking ? <Link className="text-gold-300 hover:underline" to={`/bookings?open=${p.booking.id}`}>{p.booking.bookingNumber}</Link> : p.order ? p.order.orderNumber : p.purpose === 'WALLET_TOPUP' ? 'Wallet top-up' : p.purpose === 'MEMBERSHIP' && p.plan ? <><span className="block">{p.plan.isGamePass ? 'Game pass' : 'Membership'}</span><span className="block text-xs text-muted">{p.plan.name}</span></> : p.purpose.toLowerCase()) },
          { header: 'Customer', cell: (p) => p.booking?.customerName ?? p.user?.name ?? p.user?.phone ?? '—' },
          { header: 'Method', cell: (p) => <div><p>{METHOD_LABEL[p.method] ?? p.method}</p>{(p.reference ?? p.providerPaymentId) && <p className="font-mono text-xs text-muted">{p.reference ?? p.providerPaymentId}</p>}</div> },
          { header: 'Collected by', cell: (p) => p.receivedByName ?? (p.provider === 'RAZORPAY' ? 'Online' : '—') },
          { header: 'Amount', cell: (p) => <div><p className="font-medium">{rupees(p.amount)}</p>{Number(p.amountRefunded) > 0 && <p className="text-xs text-muted">−{rupees(p.amountRefunded)} refunded</p>}</div>, className: 'text-right' },
          { header: 'Status', cell: (p) => <Badge tone={p.status === 'CAPTURED' ? 'success' : p.status === 'FAILED' ? 'danger' : p.status.includes('REFUNDED') ? 'warning' : 'muted'}>{p.status.toLowerCase().replace('_', ' ')}</Badge> },
        ]}
      />
      <Pagination page={page} pageSize={25} total={list.data?.meta.total ?? 0} onPage={setPage} />
    </>
  );
}

function PendingCollection() {
  const { can } = useAuth();
  const [slot, setSlot] = useState('all');
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const params = new URLSearchParams({ when: slot, ...(source ? { source } : {}), ...(q ? { q } : {}) });
  const list = useQuery({ queryKey: ['payments-outstanding', params.toString()], queryFn: () => api.get<Pending>(`/api/v1/admin/payments/outstanding?${params}`) });
  useLiveQueries(['payment', 'booking'], [['payments-outstanding']]);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <FilterSelect label="Slot" value={slot} onChange={setSlot} options={[['all', 'Any time'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['past', 'Already played']]} className="w-40" />
        <FilterSelect label="Source" value={source} onChange={setSource} options={[['', 'All'], ...Object.entries(SOURCE_LABEL)]} className="w-36" />
        <Field label="Search">{(ids) => <Input {...ids} placeholder="Booking, phone, name" value={q} onChange={(e) => setQ(e.target.value)} />}</Field>
        {list.data && <p className="ml-auto text-sm"><span className="text-muted">{list.data.count} bookings ·</span> <strong className="text-amber-300">{rupees(list.data.outstanding)}</strong> <span className="text-muted">to collect</span></p>}
      </div>
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      {notice && <Alert tone="success" className="mb-4">✓ {notice}</Alert>}
      <DataTable
        rows={list.data?.rows}
        loading={list.isPending}
        empty="Nothing to collect. Every confirmed booking is paid."
        columns={[
          { header: 'Slot', cell: (b) => when(b.startAt) },
          { header: 'Booking', cell: (b) => <Link className="text-gold-300 hover:underline" to={`/bookings?open=${b.id}`}>{b.bookingNumber}</Link> },
          { header: 'Customer', cell: (b) => <><span className="block">{b.customerName ?? '—'}</span><span className="text-xs text-muted">{b.customerPhone}</span></> },
          { header: 'Source', cell: (b) => SOURCE_LABEL[b.source] ?? b.source },
          { header: 'Total', cell: (b) => rupees(b.total), className: 'text-right' },
          { header: 'Paid', cell: (b) => rupees(b.paid), className: 'text-right' },
          { header: 'Due', cell: (b) => <strong className="text-amber-300">{rupees(b.outstanding)}</strong>, className: 'text-right' },
          { header: 'Payment', cell: (b) => <PaymentStatusBadge status={b.paymentStatus} /> },
          { header: 'Collect', cell: (b) => (can('pos:operate') ? <QuickCollect key={b.id + b.outstanding} bookingId={b.id} due={b.outstanding} label={`${b.bookingNumber}${b.customerName ? ` · ${b.customerName}` : ''}`} onDone={(msg) => setNotice(`${b.bookingNumber} (${b.customerName ?? b.customerPhone ?? 'walk-in'}): ${msg}`)} /> : null), className: 'text-right' },
        ]}
      />
    </>
  );
}

function RefundsList() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['refunds', status, page], queryFn: () => api.getPage<RefundRow[]>(`/api/v1/admin/refunds?page=${page}${status ? `&status=${status}` : ''}`) });
  return (
    <>
      <div className="mb-3"><FilterSelect label="Status" value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[['', 'All'], ['PENDING', 'Pending'], ['PROCESSED', 'Processed'], ['FAILED', 'Failed']]} /></div>
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      <DataTable<RefundRow>
        rows={list.data?.data}
        loading={list.isPending}
        empty="No refunds."
        columns={[
          { header: 'Requested', cell: (r) => when(r.createdAt) },
          { header: 'Booking', cell: (r) => (r.payment.booking ? <Link className="text-gold-300 hover:underline" to={`/bookings?open=${r.payment.booking.id}`}>{r.payment.booking.bookingNumber}</Link> : '—') },
          { header: 'Customer', cell: (r) => r.payment.booking?.customerName ?? '—' },
          { header: 'Original payment', cell: (r) => `${METHOD_LABEL[r.payment.method] ?? r.payment.method} ${rupees(r.payment.amount)}` },
          { header: 'Refund', cell: (r) => <strong>{rupees(r.amount)}</strong>, className: 'text-right' },
          { header: 'Status', cell: (r) => <Badge tone={r.status === 'PROCESSED' ? 'success' : r.status === 'FAILED' ? 'danger' : 'warning'}>{r.status.toLowerCase()}</Badge> },
          { header: 'Reason / approved by', cell: (r) => <span className="text-xs">{r.failureReason ?? r.reason}{r.initiatedBy ? ` · ${r.initiatedBy}` : ''}</span> },
        ]}
      />
      <Pagination page={page} pageSize={25} total={list.data?.meta.total ?? 0} onPage={setPage} />
    </>
  );
}

function Settlement() {
  const [from, setFrom] = useState(localDate(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(localDate());
  const reconcile = useMutation({ mutationFn: () => api.post<Reconcile>('/api/v1/admin/payments/reconcile', { from, to }) });
  return (
    <>
      <p className="mb-4 text-sm text-muted">Online payments settle from your Razorpay account to your bank. Reconcile to recover payments a customer completed after closing the browser and to spot mismatches.</p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="From">{(ids) => <Input {...ids} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="To">{(ids) => <Input {...ids} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Button variant="glass" disabled={reconcile.isPending} onClick={() => reconcile.mutate()}>{reconcile.isPending ? 'Checking with Razorpay…' : 'Reconcile with Razorpay'}</Button>
      </div>
      {reconcile.error && <Alert className="mb-4">{errText(reconcile.error)}</Alert>}
      {reconcile.data && (
        <Alert tone={reconcile.data.missingLocally.length || reconcile.data.amountMismatch.length || reconcile.data.notCapturedAtRazorpay.length ? 'warning' : 'success'}>
          Checked {reconcile.data.checked} Razorpay payments: {reconcile.data.matched} matched, {reconcile.data.recovered.length} recovered (now applied).
          {reconcile.data.missingLocally.length > 0 && ` ${reconcile.data.missingLocally.length} not created by this system (${reconcile.data.missingLocally.join(', ')}).`}
          {reconcile.data.amountMismatch.length > 0 && ` Amount mismatch: ${reconcile.data.amountMismatch.join(', ')}.`}
          {reconcile.data.notCapturedAtRazorpay.length > 0 && ` Captured here but not at Razorpay: ${reconcile.data.notCapturedAtRazorpay.length}.`}
        </Alert>
      )}
    </>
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
    <Card className="rs-form space-y-3 p-4">
      <h4 className="text-sm font-semibold">Reschedule ({b.durationMinutes} min)</h4>
      <div className="rs-grid">
        <Field label="Station">{(ids) => <Select {...ids} value={stationId} onChange={(e) => setStationId(e.target.value)}>{sameBranch.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}{!sameBranch.length && <option value={b.station.id}>{b.station.name}</option>}</Select>}</Field>
        <Field label="Date">{(ids) => <Input {...ids} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Start">{(ids) => <TimeSelect ids={ids} label="Start" value={time} onChange={setTime} />}</Field>
        <Field label="Reason (optional)">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
      {preview.error && <Alert tone="warning">{errText(preview.error)}</Alert>}
      {preview.data && (preview.data.available ? <p className="rs-ok">Free. The customer keeps the agreed price of {rupees(preview.data.keptPrice)}{preview.data.listPriceAtNewTime !== preview.data.keptPrice ? ` (that time normally costs ${rupees(preview.data.listPriceAtNewTime)})` : ''}. They get a WhatsApp with the new time.</p> : <Alert tone="warning">{preview.data.stationName} is booked at that time.</Alert>)}
      {m.error && <Alert>{errText(m.error)}</Alert>}
      <Button size="sm" disabled={m.isPending || !preview.data?.available} onClick={() => m.mutate()}>Move booking</Button>
    </Card>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { formatINR } from '@gcs/shared';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, PageHeader, useList } from '../components/kit.js';
import { SellMembership } from './growth-admin.js';
import { downloadFile } from '../components/ops-kit.js';
import { BookingStatusBadge, isMobile, MOBILE_INPUT, mobileDigits, mobileHint, fmtDate, fmtDateTime, METHOD_LABEL, Pagination, PaymentStatusBadge, SOURCE_LABEL, StatCard } from '../components/admin-ui.js';
import { Link } from 'react-router-dom';

interface CustomerRow { id: string; phone: string; name: string | null; email: string | null; status: string; loyaltyPoints: number; walletBalance: string; lastLoginAt: string | null; createdAt: string; bookingCount: number }
interface CustomerDetail extends CustomerRow {
  dateOfBirth: string | null;
  crmNotes: string | null;
  blockedReason: string | null;
  marketingConsent: boolean;
  whatsappOptIn: boolean;
  stats: { bookings: number; totalSpend: string; gamingHours: number; outstanding: string; outstandingBookings: number; cancelled: number; noShows: number; bySource: Record<string, number> };
  membership: { plan: string; endsAt: string; isGamePass?: boolean; hoursRemaining?: string } | null;
  recentBookings: Array<{ id: string; bookingNumber: string; startAt: string; durationMinutes: number; status: string; source: string; total: string; paid: string; outstanding: string; paymentStatus: string; station: { name: string } }>;
  outstandingBookings: Array<{ id: string; bookingNumber: string; startAt: string; status: string; total: string; paid: string; outstanding: string }>;
  cancellations: Array<{ id: string; bookingNumber: string; startAt: string; status: string; cancelReason: string | null; cancelledAt: string | null; total: string; amountPaid: string; amountRefunded: string }>;
  payments: Array<{ id: string; method: string; purpose: string; amount: string; amountRefunded: string; status: string; capturedAt: string | null; reference: string | null; receivedByName: string | null; booking: { id: string; bookingNumber: string } | null }>;
}
type CTab = 'overview' | 'bookings' | 'payments' | 'cancellations';

interface Ledger {
  wallet: Array<{ id: string; type: string; amount: string; balanceAfter: string; reason: string | null; createdAt: string }>;
  points: Array<{ id: string; type: string; points: number; balanceAfter: number; reason: string | null; createdAt: string }>;
}
const newKey = () => (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '');

/** Wallet credit/debit and points adjustments, each with a reason, recorded in the customer's ledgers and the audit log. */
function Adjustments({ id, onDone }: { id: string; onDone: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const ledger = useQuery({ queryKey: ['ledger', id], queryFn: () => api.get<Ledger>(`/api/v1/admin/customers/${id}/ledger`) });
  const [kind, setKind] = useState<'wallet' | 'points'>(can('booking:refund') ? 'wallet' : 'points');
  const [direction, setDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [amount, setAmount] = useState('');
  const [why, setWhy] = useState('');
  const [key, setKey] = useState(newKey);
  const m = useMutation({
    mutationFn: () =>
      kind === 'wallet'
        ? api.post(`/api/v1/admin/customers/${id}/wallet`, { direction, amount, reason: why }, { 'Idempotency-Key': key })
        : api.post(`/api/v1/admin/customers/${id}/points`, { points: (direction === 'DEBIT' ? -1 : 1) * Number(amount), reason: why }),
    onSuccess: () => {
      setAmount('');
      setWhy('');
      setKey(newKey());
      void qc.invalidateQueries({ queryKey: ['ledger', id] });
      onDone();
    },
  });
  const rows = kind === 'wallet' ? ledger.data?.wallet.map((w) => [w.createdAt, w.type, formatINR(w.amount), w.reason] as const) : ledger.data?.points.map((p) => [p.createdAt, p.type, `${p.points > 0 ? '+' : ''}${p.points}`, p.reason] as const);
  return (
    <div className="cust-dlg-adjust space-y-3">
      <div className="cust-dlg-seg flex gap-2" role="tablist" aria-label="Ledger">
        {can('booking:refund') && <Button size="sm" role="tab" aria-selected={kind === 'wallet'} variant={kind === 'wallet' ? 'primary' : 'ghost'} onClick={() => setKind('wallet')}>Wallet</Button>}
        {can('customer:manage') && <Button size="sm" role="tab" aria-selected={kind === 'points'} variant={kind === 'points' ? 'primary' : 'ghost'} onClick={() => setKind('points')}>Points</Button>}
      </div>
      <div className="cust-dlg-adjrow grid gap-2 sm:grid-cols-[8rem_8rem_1fr_auto] sm:items-end">
        <Field label="Adjust">{(ids) => <select {...ids} className="h-11 rounded-xl border border-line bg-bg-2 px-3" value={direction} onChange={(e) => setDirection(e.target.value as 'CREDIT' | 'DEBIT')}><option value="CREDIT">Add</option><option value="DEBIT">Deduct</option></select>}</Field>
        <Field label={kind === 'wallet' ? 'Amount (₹)' : 'Points'}>{(ids) => <Input {...ids} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
        <Field label="Reason">{(ids) => <Input {...ids} value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
        <Button disabled={m.isPending || !amount || why.trim().length < 3} onClick={() => m.mutate()}>Apply</Button>
      </div>
      {errText(m.error) && <Alert>{errText(m.error)}</Alert>}
      {rows && rows.length > 0 && (
        <ul className="max-h-40 space-y-1 overflow-y-auto">
          {rows.map(([at, type, value, reason], i) => (
            <li key={i} className="flex justify-between gap-3"><span className="text-muted">{new Date(at).toLocaleDateString('en-IN')} {type.toLowerCase()}{reason ? `, ${reason}` : ''}</span><span>{value}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CustomerDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => api.get<CustomerDetail>(`/api/v1/admin/customers/${id}`) });
  const [notes, setNotes] = useState('');
  const [dob, setDob] = useState('');
  const [reason, setReason] = useState('');
  const [tab, setTab] = useState<CTab>('overview');
  useEffect(() => {
    if (q.data) {
      setNotes(q.data.crmNotes ?? '');
      setDob(q.data.dateOfBirth?.slice(0, 10) ?? '');
    }
  }, [q.data]);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['customer', id] });
    void qc.invalidateQueries({ queryKey: ['/customers'] });
  };
  const save = useMutation({ mutationFn: () => api.put(`/api/v1/admin/customers/${id}`, { crmNotes: notes || null, dateOfBirth: dob || null }), onSuccess: done });
  const block = useMutation({ mutationFn: (blocked: boolean) => api.post(`/api/v1/admin/customers/${id}/block`, { blocked, reason: reason || undefined }), onSuccess: done });
  const c = q.data;
  return (
    <Modal open onClose={onClose} title={c ? c.name ?? c.phone : 'Customer'} size="lg">
      {q.error ? <Alert>{errText(q.error)}</Alert> : !c ? (
        <p className="text-muted">Loading…</p>
      ) : (
        <div className="cust-dlg max-h-[75vh] space-y-4 overflow-y-auto pr-1 text-sm">
          <p className="cust-dlg-meta text-muted">{c.phone}{c.email ? ` · ${c.email}` : ''} · joined {new Date(c.createdAt).toLocaleDateString('en-IN')}</p>
          {c.status === 'BLOCKED' && <Alert>Blocked: {c.blockedReason}</Alert>}
          <div className="cust-dlg-stats grid grid-cols-2 gap-2 sm:grid-cols-4">
            <StatCard label="Bookings" value={c.stats.bookings} hint={Object.entries(c.stats.bySource).map(([k, v]) => `${SOURCE_LABEL[k] ?? k} ${v}`).join(' · ') || undefined} />
            <StatCard label="Total paid" value={formatINR(c.stats.totalSpend)} hint={`${c.stats.gamingHours} h played`} />
            <StatCard label="Outstanding" value={formatINR(c.stats.outstanding)} tone={Number(c.stats.outstanding) > 0 ? 'warning' : undefined} hint={`${c.stats.outstandingBookings} booking${c.stats.outstandingBookings === 1 ? '' : 's'}`} />
            <StatCard label="Cancelled / no-show" value={`${c.stats.cancelled} / ${c.stats.noShows}`} />
          </div>
          <div role="tablist" aria-label="Customer" className="cust-dlg-tabs flex gap-1 overflow-x-auto">
            {([['overview', 'Overview'], ['bookings', `Bookings (${c.recentBookings.length})`], ['payments', `Payments (${c.payments.length})`], ['cancellations', `Cancellations (${c.cancellations.length})`]] as Array<[CTab, string]>).map(([k, l]) => (
              <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)} className={`cust-dlg-tab shrink-0 ${tab === k ? 'is-on' : ''}`}>{l}</button>
            ))}
          </div>
          {tab === 'bookings' && (
            <DataTable rows={c.recentBookings} empty="No bookings yet." columns={[
              { header: 'Slot', cell: (b) => fmtDateTime(b.startAt) },
              { header: 'Booking', cell: (b) => <Link className="text-gold-300 hover:underline" to={`/bookings?open=${b.id}`}>{b.bookingNumber}</Link> },
              { header: 'Station', cell: (b) => b.station.name },
              { header: 'Source', cell: (b) => SOURCE_LABEL[b.source] ?? b.source },
              { header: 'Total', cell: (b) => formatINR(b.total), className: 'text-right' },
              { header: 'Status', cell: (b) => <div className="flex flex-wrap gap-1"><BookingStatusBadge status={b.status} /><PaymentStatusBadge status={b.paymentStatus} /></div> },
            ]} />
          )}
          {tab === 'payments' && (
            <DataTable rows={c.payments} empty="No payments recorded." columns={[
              { header: 'Date', cell: (p) => fmtDateTime(p.capturedAt) },
              { header: 'For', cell: (p) => (p.booking ? <Link className="text-gold-300 hover:underline" to={`/bookings?open=${p.booking.id}`}>{p.booking.bookingNumber}</Link> : p.purpose.toLowerCase().replace('_', ' ')) },
              { header: 'Method', cell: (p) => <>{METHOD_LABEL[p.method] ?? p.method}{p.reference && <span className="block font-mono text-xs text-muted">{p.reference}</span>}</> },
              { header: 'Collected by', cell: (p) => p.receivedByName ?? '—' },
              { header: 'Amount', cell: (p) => <>{formatINR(p.amount)}{Number(p.amountRefunded) > 0 && <span className="block text-xs text-muted">−{formatINR(p.amountRefunded)} refunded</span>}</>, className: 'text-right' },
            ]} />
          )}
          {tab === 'cancellations' && (
            <DataTable rows={c.cancellations} empty="No cancellations or no-shows." columns={[
              { header: 'Slot', cell: (b) => fmtDateTime(b.startAt) },
              { header: 'Booking', cell: (b) => <Link className="text-gold-300 hover:underline" to={`/bookings?open=${b.id}`}>{b.bookingNumber}</Link> },
              { header: 'Status', cell: (b) => <BookingStatusBadge status={b.status} /> },
              { header: 'Reason', cell: (b) => b.cancelReason ?? '—' },
              { header: 'Paid / refunded', cell: (b) => `${formatINR(b.amountPaid)} / ${formatINR(b.amountRefunded)}`, className: 'text-right' },
            ]} />
          )}
          {tab === 'overview' && (
          <>
          <ul className="cust-dlg-chips">
            <li><span>Loyalty points</span><strong>{c.loyaltyPoints}</strong></li>
            <li><span>Wallet</span><strong>{formatINR(c.walletBalance)}</strong></li>
            <li><span>{c.membership?.isGamePass ? 'Game pass' : 'Membership'}</span><strong>{c.membership ? `${c.membership.plan}${c.membership.isGamePass ? ` · ${Number(c.membership.hoursRemaining ?? 0)} h left` : ''} until ${fmtDate(c.membership.endsAt)}` : 'None'}</strong></li>
            <li><span>WhatsApp updates</span><strong>{c.whatsappOptIn ? 'Yes' : 'No'}</strong></li>
            <li><span>Marketing</span><strong>{c.marketingConsent ? 'Yes' : 'No'}</strong></li>
          </ul>
          {c.outstandingBookings.length > 0 && (
            <Alert tone="warning">
              {formatINR(c.stats.outstanding)} is still due on {c.outstandingBookings.map((b, i) => <span key={b.id}>{i > 0 && ', '}<Link className="underline" to={`/bookings?open=${b.id}`}>{b.bookingNumber}</Link> ({formatINR(b.outstanding)})</span>)}.
            </Alert>
          )}
          {(can('booking:refund') || can('customer:manage')) && <Adjustments id={id} onDone={done} />}
          {can('pos:operate') && c.status !== 'BLOCKED' && <SellMembership userId={id} onDone={done} />}
          {can('customer:manage') && (
            <>
              <Field label="Birthday">{(ids) => <Input {...ids} type="date" value={dob} onChange={(e) => setDob(e.target.value)} />}</Field>
              <Field label="Notes (staff only)">{(ids) => <Textarea {...ids} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
              {errText(save.error) && <Alert>{errText(save.error)}</Alert>}
              <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
              <div className="cust-dlg-danger">
                {c.status === 'BLOCKED' ? (
                  <Button variant="glass" onClick={() => block.mutate(false)}>Unblock customer</Button>
                ) : (
                  <div className="space-y-2">
                    <Field label="Reason for blocking">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
                    <Button variant="danger" disabled={!reason.trim()} onClick={() => block.mutate(true)}>Block customer</Button>
                  </div>
                )}
                {errText(block.error) && <Alert className="mt-2">{errText(block.error)}</Alert>}
              </div>
            </>
          )}
          </>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Register a walk-in customer at the counter (they can later sign in on the website with the same phone). */
function AddCustomer({ onDone }: { onDone: (id: string) => void }) {
  const [v, setV] = useState({ phone: '', name: '', email: '', dateOfBirth: '' });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: () => api.post<{ id: string }>('/api/v1/admin/customers', { phone: v.phone.trim(), name: v.name.trim(), email: v.email.trim() || null, dateOfBirth: v.dateOfBirth || null }),
    onSuccess: (c) => onDone(c.id),
  });
  return (
    <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Mobile number" error={mobileHint(v.phone)}>{(ids) => <Input {...ids} {...MOBILE_INPUT} autoFocus value={v.phone} onChange={(e) => setV((x) => ({ ...x, phone: mobileDigits(e.target.value) }))} />}</Field>
        <Field label="Name">{(ids) => <Input {...ids} value={v.name} onChange={set('name')} />}</Field>
        <Field label="Email (optional)">{(ids) => <Input {...ids} type="email" value={v.email} onChange={set('email')} />}</Field>
        <Field label="Birthday (optional)">{(ids) => <Input {...ids} type="date" value={v.dateOfBirth} onChange={set('dateOfBirth')} />}</Field>
      </div>
      {errText(m.error) && <Alert>{errText(m.error)}</Alert>}
      <Button type="submit" disabled={m.isPending || !isMobile(v.phone) || !v.name.trim()}>{m.isPending ? 'Saving…' : 'Add customer'}</Button>
    </form>
  );
}

const SEGMENTS = [
  ['all', 'All customers'],
  ['members', 'Active members'],
  ['inactive', 'Not visited in 30 days'],
  ['birthday_month', 'Birthday this month'],
  ['consented', 'Agreed to offers'],
  ['blocked', 'Blocked'],
] as const;

export function CustomersPage() {
  const { can } = useAuth();
  const [segment, setSegment] = useState<(typeof SEGMENTS)[number][0]>('all');
  const list = useList<CustomerRow>('/customers', { segment });
  const [open, setOpen] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const total = list.query.data?.meta.total ?? 0;
  return (
    <section aria-label="Customers">
      <PageHeader
        title="Customers"
        description={`${total} customer${total === 1 ? '' : 's'}${segment === 'all' ? '' : ` in "${SEGMENTS.find((x) => x[0] === segment)![1]}"`}.`}
        actions={
          <>
            {can('report:export') && (
              <Button variant="glass" size="sm" onClick={() => downloadFile(`/api/v1/admin/customers?segment=${segment}&format=csv${list.q ? `&q=${encodeURIComponent(list.q)}` : ''}`, `customers-${segment}.csv`).catch((e: Error) => setExportError(e.message))}>
                Export CSV
              </Button>
            )}
            {can('customer:manage') && <Button size="sm" onClick={() => setAdding(true)}>Add customer</Button>}
          </>
        }
      />
      {exportError && <Alert className="mb-4">{exportError}</Alert>}
      <div className="mb-4 flex flex-wrap gap-3">
        <Input aria-label="Search customers" placeholder="Search by phone, name or email" className="max-w-sm" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        <Select aria-label="Segment" className="w-full sm:w-56" value={segment} onChange={(e) => { setSegment(e.target.value as typeof segment); list.setPage(1); }}>
          {SEGMENTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      <DataTable<CustomerRow>
        rows={list.query.data?.data}
        loading={list.query.isPending}
        empty="No customers found. Customers appear after their first sign-in, or add one at the counter."
        onRowClick={(c) => setOpen(c.id)}
        columns={[
          { header: 'Customer', cell: (c) => <><p className="font-medium">{c.name ?? '—'}</p><p className="text-xs text-muted">{c.phone}</p></> },
          { header: 'Bookings', cell: (c) => c.bookingCount },
          { header: 'Points', cell: (c) => c.loyaltyPoints },
          { header: 'Wallet', cell: (c) => formatINR(c.walletBalance) },
          { header: 'Joined', cell: (c) => new Date(c.createdAt).toLocaleDateString('en-IN') },
          { header: '', cell: (c) => c.status === 'BLOCKED' && <Badge tone="danger">blocked</Badge> },
        ]}
      />
      <Pagination page={list.page} pageSize={25} total={total} onPage={list.setPage} />
      <Modal open={adding} onClose={() => setAdding(false)} title="Add customer">
        {adding && <AddCustomer onDone={(id) => { setAdding(false); void list.query.refetch(); setOpen(id); }} />}
      </Modal>
      {open && <CustomerDialog id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

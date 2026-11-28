import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { formatINR } from '@gcs/shared';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, PageHeader, useList } from '../components/kit.js';
import { SellMembership } from './growth-admin.js';
import { downloadFile } from '../components/ops-kit.js';

interface CustomerRow { id: string; phone: string; name: string | null; email: string | null; status: string; loyaltyPoints: number; walletBalance: string; lastLoginAt: string | null; createdAt: string; bookingCount: number }
interface CustomerDetail extends CustomerRow {
  dateOfBirth: string | null;
  crmNotes: string | null;
  blockedReason: string | null;
  marketingConsent: boolean;
  whatsappOptIn: boolean;
  stats: { bookings: number; totalSpend: string; gamingHours: number };
  membership: { plan: string; endsAt: string } | null;
  recentBookings: Array<{ id: string; bookingNumber: string; startAt: string; durationMinutes: number; status: string; total: string; station: { name: string } }>;
}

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
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex gap-2" role="tablist" aria-label="Ledger">
        {can('booking:refund') && <Button size="sm" role="tab" aria-selected={kind === 'wallet'} variant={kind === 'wallet' ? 'primary' : 'ghost'} onClick={() => setKind('wallet')}>Wallet</Button>}
        {can('customer:manage') && <Button size="sm" role="tab" aria-selected={kind === 'points'} variant={kind === 'points' ? 'primary' : 'ghost'} onClick={() => setKind('points')}>Points</Button>}
      </div>
      <div className="grid gap-2 sm:grid-cols-[auto_8rem_1fr_auto] sm:items-end">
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
    <Modal open onClose={onClose} title={c ? c.name ?? c.phone : 'Customer'}>
      {!c ? (
        <p className="text-muted">Loading…</p>
      ) : (
        <div className="max-h-[75vh] space-y-4 overflow-y-auto pr-1 text-sm">
          <p className="text-muted">{c.phone}{c.email ? ` · ${c.email}` : ''} · joined {new Date(c.createdAt).toLocaleDateString('en-IN')}</p>
          {c.status === 'BLOCKED' && <Alert>Blocked: {c.blockedReason}</Alert>}
          <div className="grid grid-cols-3 gap-2">
            {[['Bookings', c.stats.bookings], ['Spent', formatINR(c.stats.totalSpend)], ['Hours played', c.stats.gamingHours], ['Loyalty points', c.loyaltyPoints], ['Wallet', formatINR(c.walletBalance)], ['Membership', c.membership?.plan ?? '—']].map(([l, v]) => (
              <Card key={String(l)} className="p-3"><p className="text-xs text-muted">{l}</p><p className="font-stat text-xl">{v}</p></Card>
            ))}
          </div>
          <p className="text-xs text-muted">WhatsApp updates: {c.whatsappOptIn ? 'yes' : 'no'} · Marketing: {c.marketingConsent ? 'yes' : 'no'}</p>
          {c.recentBookings.length > 0 && (
            <ul className="space-y-1">{c.recentBookings.map((b) => <li key={b.id}>{new Date(b.startAt).toLocaleDateString('en-IN')} · {b.station.name} · {b.durationMinutes} min · {formatINR(b.total)} · {b.status.toLowerCase()}</li>)}</ul>
          )}
          {(can('booking:refund') || can('customer:manage')) && <Adjustments id={id} onDone={done} />}
          {can('pos:operate') && c.status !== 'BLOCKED' && <SellMembership userId={id} onDone={done} />}
          {can('customer:manage') && (
            <>
              <Field label="Birthday">{(ids) => <Input {...ids} type="date" value={dob} onChange={(e) => setDob(e.target.value)} />}</Field>
              <Field label="Notes (staff only)">{(ids) => <Textarea {...ids} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
              {errText(save.error) && <Alert>{errText(save.error)}</Alert>}
              <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
              <div className="border-t border-line pt-4">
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
        </div>
      )}
    </Modal>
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
  const total = list.query.data?.meta.total ?? 0;
  return (
    <section aria-label="Customers">
      <PageHeader
        title="Customers"
        description={`${total} customer${total === 1 ? '' : 's'}${segment === 'all' ? ' have signed in with WhatsApp' : ` in "${SEGMENTS.find((x) => x[0] === segment)![1]}"`}.`}
        actions={
          can('report:export') && (
            <Button variant="glass" size="sm" onClick={() => downloadFile(`/api/v1/admin/customers?segment=${segment}&format=csv${list.q ? `&q=${encodeURIComponent(list.q)}` : ''}`, `customers-${segment}.csv`).catch((e: Error) => setExportError(e.message))}>
              Export CSV
            </Button>
          )
        }
      />
      {exportError && <Alert className="mb-4">{exportError}</Alert>}
      <div className="mb-4 flex flex-wrap gap-3">
        <Input aria-label="Search customers" placeholder="Search by phone, name or email" className="max-w-sm" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        <Select aria-label="Segment" className="w-56" value={segment} onChange={(e) => { setSegment(e.target.value as typeof segment); list.setPage(1); }}>
          {SEGMENTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      <DataTable<CustomerRow>
        rows={list.query.data?.data}
        loading={list.query.isPending}
        empty="No customers yet. They appear after their first WhatsApp sign-in."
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
      {total > 25 && (
        <div className="mt-3 flex gap-3 text-sm">
          <Button size="sm" variant="ghost" disabled={list.page === 1} onClick={() => list.setPage(list.page - 1)}>Previous</Button>
          <Button size="sm" variant="ghost" disabled={list.page * 25 >= total} onClick={() => list.setPage(list.page + 1)}>Next</Button>
        </div>
      )}
      {open && <CustomerDialog id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

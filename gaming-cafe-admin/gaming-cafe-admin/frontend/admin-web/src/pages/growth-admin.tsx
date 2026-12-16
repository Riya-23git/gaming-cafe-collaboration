import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatINR } from '@gcs/shared';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText } from '../components/kit.js';
import { downloadFile } from '../components/ops-kit.js';

/* ------------------------------------------------------------------ tournament registrations ------------------------ */

interface Registration {
  id: string;
  status: 'PENDING_PAYMENT' | 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED' | 'CHECKED_IN' | 'DISQUALIFIED';
  gamerTag: string | null;
  createdAt: string;
  user: { name: string | null; phone: string } | null;
  team: { name: string; members: Array<{ name: string }> } | null;
  payment: { method: string; status: string; amount: string; amountRefunded: string } | null;
}
const REG_TONE = { CONFIRMED: 'success', CHECKED_IN: 'success', PENDING_PAYMENT: 'warning', WAITLISTED: 'brand', CANCELLED: 'muted', DISQUALIFIED: 'danger' } as const;

export function RegistrationsDialog({ tournament, onClose }: { tournament: { id: string; title: string }; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['registrations', tournament.id], queryFn: () => api.get<{ registrations: Registration[]; tournament: { maxSlots: number; registeredCount: number } } | Registration[]>(`/api/v1/admin/tournaments/${tournament.id}/registrations`) });
  const [cancelling, setCancelling] = useState<Registration | null>(null);
  const [reason, setReason] = useState('');
  const [refund, setRefund] = useState(true);
  const cancel = useMutation({
    mutationFn: () => api.post(`/api/v1/admin/tournament-registrations/${cancelling!.id}/cancel`, { reason, refund }),
    onSuccess: () => {
      setCancelling(null);
      setReason('');
      void qc.invalidateQueries({ queryKey: ['registrations', tournament.id] });
      void qc.invalidateQueries({ queryKey: ['/tournaments'] });
    },
  });
  const rows = Array.isArray(q.data) ? q.data : q.data?.registrations;
  const featureOff = q.error instanceof ApiClientError && q.error.code === 'FEATURE_NOT_AVAILABLE';
  return (
    <Modal open onClose={onClose} title={`Registrations: ${tournament.title}`} size="xl">
      {featureOff ? (
        <Alert tone="info">Online tournament registration is part of a higher plan.</Alert>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-end">
            <Button size="sm" variant="glass" onClick={() => void downloadFile(`/api/v1/admin/tournaments/${tournament.id}/registrations?format=csv`, `registrations-${tournament.id}.csv`)}>Download CSV</Button>
          </div>
          {q.error && !featureOff && <Alert>{errText(q.error)}</Alert>}
          {cancel.error && <Alert>{errText(cancel.error)}</Alert>}
          <DataTable
            loading={q.isPending}
            rows={rows}
            empty="Nobody has registered yet."
            columns={[
              { header: 'Player', cell: (r) => <><p className="font-medium">{r.gamerTag ?? r.user?.name ?? '-'}</p><p className="text-xs text-muted">{r.user?.name ?? ''} {r.user?.phone ?? ''}</p></> },
              { header: 'Team', cell: (r) => (r.team ? <><p>{r.team.name}</p><p className="text-xs text-muted">{r.team.members.map((m) => m.name).join(', ')}</p></> : '-') },
              { header: 'Paid', cell: (r) => (r.payment ? `${formatINR(r.payment.amount)} ${r.payment.method.toLowerCase()}${Number(r.payment.amountRefunded) ? ` (refunded ${formatINR(r.payment.amountRefunded)})` : ''}` : '-') },
              { header: 'Status', cell: (r) => <Badge tone={REG_TONE[r.status]}>{r.status.replace('_', ' ').toLowerCase()}</Badge> },
              { header: '', className: 'text-right', cell: (r) => (can('booking:refund') && ['CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED'].includes(r.status) ? <Button size="sm" variant="ghost" onClick={() => setCancelling(r)}>Cancel</Button> : null) },
            ]}
          />
          {cancelling && (
            <Card className="space-y-3 p-4">
              <p className="font-medium">Cancel {cancelling.gamerTag ?? 'this entry'}</p>
              <Field label="Reason (the player sees it)">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
              {cancelling.payment && (
                <Select aria-label="Refund" value={refund ? 'yes' : 'no'} onChange={(e) => setRefund(e.target.value === 'yes')}>
                  <option value="yes">Refund the entry fee</option>
                  <option value="no">No refund</option>
                </Select>
              )}
              <div className="flex gap-2">
                <Button variant="danger" size="sm" disabled={reason.trim().length < 3 || cancel.isPending} onClick={() => cancel.mutate()}>Cancel entry</Button>
                <Button variant="ghost" size="sm" onClick={() => setCancelling(null)}>Keep</Button>
              </div>
            </Card>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ members ------------------------------------------ */

interface Member {
  id: string;
  status: 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
  startsAt: string;
  endsAt: string;
  hoursRemaining: string;
  user: { id: string; name: string | null; phone: string };
  membershipPlan: { name: string; includedHours?: string };
}

export function MembersList({ kind = 'plan' }: { kind?: 'plan' | 'pass' }) {
  const [status, setStatus] = useState<'ACTIVE' | 'EXPIRED' | ''>('ACTIVE');
  const pass = kind === 'pass';
  const q = useQuery({ queryKey: ['members', kind, status], queryFn: () => api.get<{ rows: Member[]; active: number; revenue: string }>(`/api/v1/admin/memberships?kind=${kind}${status ? `&status=${status}` : ''}`), retry: false });
  if (q.error instanceof ApiClientError && q.error.code === 'FEATURE_NOT_AVAILABLE') return <Alert tone="info" className="mt-8">Selling memberships online and at the counter is part of a higher plan.</Alert>;
  return (
    <section className="mt-10" aria-labelledby="members-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="members-title" className="text-lg font-semibold">{pass ? 'Pass holders' : 'Members'}</h2>
          {q.data && <p className="text-sm text-muted">{q.data.active} active now{pass ? '' : ` · ${formatINR(q.data.revenue)} membership and pass sales to date`}</p>}
        </div>
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="w-40">
          <option value="ACTIVE">Active</option>
          <option value="EXPIRED">Expired</option>
          <option value="">All</option>
        </Select>
      </div>
      <DataTable
        loading={q.isPending}
        rows={q.data?.rows}
        empty={pass ? 'No game passes sold yet. Customers buy one from the Offers page, or you sell one from their customer card.' : 'No members yet. Customers buy plans from their account, or you sell one from their customer card.'}
        columns={[
          { header: 'Customer', cell: (m) => <><p className="font-medium">{m.user.name ?? '-'}</p><p className="text-xs text-muted">{m.user.phone}</p></> },
          { header: pass ? 'Pass' : 'Plan', cell: (m) => m.membershipPlan.name },
          { header: 'Hours left', cell: (m) => (pass ? `${Number(m.hoursRemaining)} of ${Number(m.membershipPlan.includedHours ?? 0)} h` : Number(m.hoursRemaining)) },
          { header: 'Valid', cell: (m) => `${new Date(m.startsAt).toLocaleDateString('en-IN')} to ${new Date(m.endsAt).toLocaleDateString('en-IN')}` },
          { header: '', cell: (m) => (pass && m.status === 'ACTIVE' && Number(m.hoursRemaining) <= 0 ? <Badge tone="muted">used up · can buy again</Badge> : <Badge tone={m.status === 'ACTIVE' ? 'success' : 'muted'}>{m.status === 'EXPIRED' && pass ? 'ended · can buy again' : m.status.toLowerCase()}</Badge>) },
        ]}
      />
    </section>
  );
}

/** Counter sale of a membership from the customer card (cash needs an open shift). */
export function SellMembership({ userId, onDone }: { userId: string; onDone: () => void }) {
  const plans = useQuery({ queryKey: ['membership-plans-active'], queryFn: () => api.get<Array<{ id: string; name: string; price: string; durationDays: number; isActive: boolean; isGamePass?: boolean; passKey?: string | null; passKeyPrice?: string | null }>>('/api/v1/admin/membership-plans?pageSize=100') });
  const [planId, setPlanId] = useState('');
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'WALLET'>('UPI');
  const [reference, setReference] = useState('');
  const [passKey, setPassKey] = useState('');
  const [ok, setOk] = useState(false);
  const sell = useMutation({
    mutationFn: () => api.post(`/api/v1/admin/customers/${userId}/memberships`, { planId, method, ...(reference ? { reference } : {}), ...(passKey.trim() ? { passKey: passKey.trim() } : {}) }),
    onSuccess: () => {
      setOk(true);
      onDone();
    },
  });
  const active = (plans.data ?? []).filter((p) => p.isActive);
  const chosen = active.find((p) => p.id === planId);
  if (!active.length) return null;
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <p className="font-medium">Sell a membership or game pass</p>
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr_auto] sm:items-end">
        <Field label="Plan">
          {(ids) => (
            <Select {...ids} value={planId} onChange={(e) => setPlanId(e.target.value)}>
              <option value="">Choose…</option>
              {active.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatINR(p.price)}{p.passKeyPrice ? ` (${formatINR(p.passKeyPrice)} with key)` : ''}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Paid by">
          {(ids) => (
            <Select {...ids} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              <option value="UPI">UPI</option>
              <option value="CASH">Cash</option>
              <option value="CARD">Card</option>
              <option value="WALLET">Wallet</option>
            </Select>
          )}
        </Field>
        <Field label="Reference (optional)">{(ids) => <Input {...ids} value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} />}</Field>
        <Button disabled={!planId || sell.isPending} onClick={() => sell.mutate()}>Sell</Button>
      </div>
      {chosen?.passKey && (
        <Field label="Pass key (optional)" hint={`With the key the customer pays ${formatINR(chosen.passKeyPrice ?? chosen.price)} instead of ${formatINR(chosen.price)}.`}>
          {(ids) => <Input {...ids} value={passKey} maxLength={40} autoCapitalize="characters" onChange={(e) => setPassKey(e.target.value)} className="sm:max-w-xs" />}
        </Field>
      )}
      {ok && <Alert tone="success">{chosen?.isGamePass ? 'Game pass added.' : 'Membership added.'}</Alert>}
      {sell.error && <Alert>{errText(sell.error)}</Alert>}
    </div>
  );
}

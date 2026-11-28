import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, PageHeader } from '../components/kit.js';
import { useLiveQueries } from '../services/live.js';
import { clock, rupees, usePosOptions } from '../components/ops-kit.js';

/*
 * Cash & shifts: each staff member opens their drawer with a float, records cash in/out during the shift, and closes
 * it by counting the cash (by denomination or as a total). The API computes the expected cash and stores the
 * variance. Managers see every shift and can close one someone forgot.
 */

interface ShiftSummary {
  id: string;
  status: 'OPEN' | 'CLOSED';
  branch: { id: string; name: string };
  staff: { id: string; name: string | null };
  openedAt: string;
  closedAt: string | null;
  openingCash: string;
  cash: { sales: string; refunds: string; payouts: string; deposits: string; adjustments: string };
  expectedCash: string;
  countedCash: string | null;
  variance: string | null;
  byMethod: Array<{ method: string; count: number; amount: string }>;
  movements: Array<{ id: string; type: string; amount: string; reason: string | null; createdAt: string }>;
}
interface ShiftRow { id: string; status: string; staff: string; branch: string; date: string; openedAt: string; closedAt: string | null; openingCash: string; expectedCash: string | null; countedCash: string | null; variance: string | null }

const NOTES = [500, 200, 100, 50, 20, 10] as const;
const TYPE_LABEL: Record<string, string> = { OPENING: 'Opening float', SALE: 'Cash sale', REFUND: 'Cash refund', PAYOUT: 'Cash out', DEPOSIT: 'Cash in', ADJUSTMENT: 'Adjustment', CLOSING: 'Counted at close' };

export function CashPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const mine = useQuery({ queryKey: ['my-shift'], queryFn: () => api.get<ShiftSummary | null>('/api/v1/admin/shifts/me') });
  useLiveQueries(['payment', 'shift'], [['my-shift'], ['shifts']]);
  const options = usePosOptions();
  const [open, setOpen] = useState({ branchId: '', openingCash: '' });
  const [move, setMove] = useState({ type: 'PAYOUT', amount: '', reason: '', expenseCategory: '' });
  const [closing, setClosing] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [coins, setCoins] = useState('');
  const [closed, setClosed] = useState<{ expectedCash: string; countedCash: string; variance: string } | null>(null);
  const counted = useMemo(() => NOTES.reduce((s, n) => s + n * (Number(counts[n]) || 0), 0) + (Number(coins) || 0), [counts, coins]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['my-shift'] });
    void qc.invalidateQueries({ queryKey: ['shifts'] });
    void qc.invalidateQueries({ queryKey: ['pos-options'] });
  };
  const openShift = useMutation({ mutationFn: () => api.post('/api/v1/admin/shifts', { branchId: open.branchId || options.data?.branch.id, openingCash: Number(open.openingCash || 0).toFixed(2) }), onSuccess: () => { setClosed(null); refresh(); } });
  const cash = useMutation({
    mutationFn: () => api.post('/api/v1/admin/shifts/me/cash', { type: move.type, amount: Number(move.amount).toFixed(2), reason: move.reason, ...(move.type === 'PAYOUT' && move.expenseCategory ? { expenseCategory: move.expenseCategory } : {}) }),
    onSuccess: () => {
      setMove({ type: 'PAYOUT', amount: '', reason: '', expenseCategory: '' });
      refresh();
    },
  });
  const close = useMutation({
    mutationFn: () => api.post<{ expectedCash: string; countedCash: string; variance: string }>('/api/v1/admin/shifts/me/close', { countedCash: counted.toFixed(2) }),
    onSuccess: (r) => {
      setClosed(r);
      setClosing(false);
      setCounts({});
      setCoins('');
      refresh();
    },
  });

  if (mine.isPending) return <Spinner />;
  const s = mine.data;
  return (
    <section aria-labelledby="cash-title" className="space-y-8">
      <PageHeader title="Cash & shifts" description="Your cash drawer for this shift. Cash taken at the POS goes into it automatically." />
      {mine.error && <Alert>{errText(mine.error)}</Alert>}
      {closed && (
        <Alert tone={Number(closed.variance) === 0 ? 'success' : 'warning'}>
          Shift closed. Expected {rupees(closed.expectedCash)}, counted {rupees(closed.countedCash)}: {Number(closed.variance) === 0 ? 'the drawer matches.' : Number(closed.variance) < 0 ? `${rupees(-Number(closed.variance))} short.` : `${rupees(closed.variance)} over.`}
        </Alert>
      )}
      {!s ? (
        <Card className="max-w-xl space-y-4 p-6">
          <h2 className="font-semibold">Open your shift</h2>
          {openShift.error && <Alert>{errText(openShift.error)}</Alert>}
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); openShift.mutate(); }}>
            <Field label="Branch">{(ids) => <Select {...ids} value={open.branchId || options.data?.branch.id || ''} onChange={(e) => setOpen({ ...open, branchId: e.target.value })}><option value={options.data?.branch.id ?? ''}>{options.data?.branch.name ?? '…'}</option></Select>}</Field>
            <Field label="Opening cash in the drawer (₹)">{(ids) => <Input {...ids} inputMode="decimal" value={open.openingCash} onChange={(e) => setOpen({ ...open, openingCash: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0" />}</Field>
            <Button type="submit" className="sm:col-span-2" disabled={openShift.isPending || !options.data}>Open shift</Button>
          </form>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Opening float', s.openingCash],
              ['Cash sales', s.cash.sales],
              ['Refunds, cash out', String(Number(s.cash.refunds) + Number(s.cash.payouts))],
              ['Expected in drawer', s.expectedCash],
            ].map(([k, v]) => (
              <Card key={k} className="p-4">
                <p className="text-sm text-muted">{k}</p>
                <p className="font-stat text-3xl">{rupees(v!)}</p>
              </Card>
            ))}
          </div>
          <p className="text-sm text-muted">{s.branch.name} · opened {clock(s.openedAt)} · taken this shift: {s.byMethod.length ? s.byMethod.map((m) => `${m.method.toLowerCase()} ${rupees(m.amount)}`).join(', ') : 'nothing yet'}</p>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="space-y-3 p-5">
              <h2 className="font-semibold">Cash in / cash out</h2>
              {cash.error && <Alert>{errText(cash.error)}</Alert>}
              <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); cash.mutate(); }}>
                <Field label="Type">{(ids) => <Select {...ids} value={move.type} onChange={(e) => setMove({ ...move, type: e.target.value })}><option value="PAYOUT">Cash out (paid from drawer)</option><option value="DEPOSIT">Cash in (added to drawer)</option></Select>}</Field>
                <Field label="Amount (₹)">{(ids) => <Input {...ids} inputMode="decimal" value={move.amount} onChange={(e) => setMove({ ...move, amount: e.target.value.replace(/[^\d.]/g, '') })} />}</Field>
                <Field label="Reason" className="sm:col-span-2">{(ids) => <Input {...ids} value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} placeholder="e.g. bought milk" />}</Field>
                {move.type === 'PAYOUT' && <Field label="Record as expense (category, optional)" className="sm:col-span-2">{(ids) => <Input {...ids} value={move.expenseCategory} onChange={(e) => setMove({ ...move, expenseCategory: e.target.value })} placeholder="e.g. Supplies" />}</Field>}
                <Button type="submit" disabled={cash.isPending || !Number(move.amount) || move.reason.trim().length < 3}>Save</Button>
              </form>
            </Card>
            <Card className="space-y-3 p-5">
              <h2 className="font-semibold">Drawer activity</h2>
              <ul className="max-h-72 space-y-1 overflow-y-auto text-sm">
                {s.movements.map((m) => (
                  <li key={m.id} className="flex justify-between gap-2">
                    <span><span className="text-muted">{clock(m.createdAt)}</span> {TYPE_LABEL[m.type] ?? m.type}{m.reason ? <span className="text-muted"> · {m.reason}</span> : null}</span>
                    <span className={`tabular-nums ${Number(m.amount) < 0 ? 'text-red-300' : ''}`}>{rupees(m.amount)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
          <Button variant="danger" onClick={() => setClosing(true)}>Close shift</Button>
          <Modal open={closing} onClose={() => setClosing(false)} title="Close shift: count the cash">
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); close.mutate(); }}>
              {close.error && <Alert>{errText(close.error)}</Alert>}
              <div className="grid grid-cols-3 gap-2">
                {NOTES.map((n) => (
                  <Field key={n} label={`₹${n} notes`}>{(ids) => <Input {...ids} inputMode="numeric" value={counts[n] ?? ''} onChange={(e) => setCounts({ ...counts, [n]: e.target.value.replace(/\D/g, '') })} />}</Field>
                ))}
              </div>
              <Field label="Coins and others (₹)">{(ids) => <Input {...ids} inputMode="decimal" value={coins} onChange={(e) => setCoins(e.target.value.replace(/[^\d.]/g, ''))} />}</Field>
              <p className="flex items-baseline justify-between"><span className="text-muted">Counted</span><span className="font-stat text-3xl">{rupees(counted)}</span></p>
              <p className="text-xs text-muted">The difference from the expected amount is recorded with the shift.</p>
              <Button type="submit" variant="danger" disabled={close.isPending}>Close with {rupees(counted)}</Button>
            </form>
          </Modal>
        </>
      )}
      {can('finance:view') && <ShiftHistory />}
    </section>
  );
}

function ShiftHistory() {
  const q = useQuery({ queryKey: ['shifts'], queryFn: () => api.get<ShiftRow[]>('/api/v1/admin/shifts') });
  const [detail, setDetail] = useState<string | null>(null);
  const d = useQuery({ queryKey: ['shift', detail], queryFn: () => api.get<ShiftSummary>(`/api/v1/admin/shifts/${detail}`), enabled: Boolean(detail) });
  return (
    <div>
      <h2 className="mb-3 font-heading text-lg font-semibold">All shifts</h2>
      <DataTable
        rows={q.data}
        loading={q.isPending}
        onRowClick={(r) => setDetail(r.id)}
        empty="No shifts yet."
        columns={[
          { header: 'Date', cell: (r) => r.date },
          { header: 'Staff', cell: (r) => r.staff ?? '—' },
          { header: 'Branch', cell: (r) => r.branch },
          { header: 'Hours', cell: (r) => `${clock(r.openedAt)}–${r.closedAt ? clock(r.closedAt) : 'open'}` },
          { header: 'Expected', cell: (r) => (r.expectedCash ? rupees(r.expectedCash) : '—') },
          { header: 'Counted', cell: (r) => (r.countedCash ? rupees(r.countedCash) : '—') },
          { header: 'Variance', cell: (r) => (r.variance === null ? <Badge tone="brand">Open</Badge> : <Badge tone={Number(r.variance) === 0 ? 'success' : Number(r.variance) < 0 ? 'danger' : 'warning'}>{rupees(r.variance)}</Badge>) },
        ]}
      />
      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} title="Shift" size="lg">
        {d.isPending ? <Spinner /> : d.data && (
          <div className="space-y-3 text-sm">
            <p>{d.data.staff.name} · {d.data.branch.name} · {clock(d.data.openedAt)}–{d.data.closedAt ? clock(d.data.closedAt) : 'open'}</p>
            <p>Taken: {d.data.byMethod.map((m) => `${m.method.toLowerCase()} ${rupees(m.amount)} (${m.count})`).join(', ') || 'nothing'}</p>
            <ul className="space-y-1">{d.data.movements.map((m) => <li key={m.id} className="flex justify-between"><span>{clock(m.createdAt)} {TYPE_LABEL[m.type] ?? m.type}{m.reason ? ` · ${m.reason}` : ''}</span><span>{rupees(m.amount)}</span></li>)}</ul>
            <p className="font-semibold">Expected {rupees(d.data.expectedCash)}{d.data.countedCash ? ` · counted ${rupees(d.data.countedCash)} · variance ${rupees(d.data.variance!)}` : ''}</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, Modal, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, PageHeader } from '../components/kit.js';
import { clock, downloadFile, minutesLabel, openPdf, rupees } from '../components/ops-kit.js';

/* Day close (Z report), the invoice register and the GST summary. Every figure is summed on the server from
 * ledger rows in the cafe's timezone. */

const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

interface DayClose {
  date: string;
  payments: { collected: string; refunded: string; net: string; byMethod: Array<{ method: string; count: number; amount: string }>; refundsByMethod: Array<{ method: string; amount: string }> };
  invoices: { issued: number; cancelled: number; taxable: string; cgst: string; sgst: string; igst: string; total: string };
  sessions: { count: number; walkIns: number; playMinutes: number; overtime: string };
  food: { items: Array<{ name: string; quantity: number; amount: string }>; total: string };
  discounts: { total: string; promotions: string; manual: string };
  expenses: { total: string; items: Array<{ category: string; amount: string }> };
  shifts: Array<{ id: string; staff: string | null; status: string; openedAt: string; closedAt: string | null; openingCash: string; expectedCash: string | null; countedCash: string | null; variance: string | null }>;
}
interface InvoiceRow { id: string; invoiceNumber: string; status: 'ISSUED' | 'CANCELLED'; issuedAt: string; buyerName: string | null; buyerPhone: string | null; buyerGstin: string | null; subtotal: string; cgst: string; sgst: string; igst: string; total: string; cancelReason: string | null }
interface Gst { byRate: Array<{ ratePercent: string; taxable: string; cgst: string; sgst: string; igst: string }>; totals: { invoices: number; cancelled: number; taxable: string; cgst: string; sgst: string; igst: string; total: string } }

export function ReportsPage() {
  const [tab, setTab] = useState<'day' | 'invoices' | 'gst'>('day');
  return (
    <section aria-labelledby="reports-title">
      <PageHeader title="Day close & invoices" description="End-of-day figures, every invoice issued, and the GST summary for your returns." />
      <div className="mb-6 inline-flex rounded-full border border-line p-1 print:hidden" role="tablist">
        {([['day', 'Day close'], ['invoices', 'Invoices'], ['gst', 'GST summary']] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-full px-4 py-2 text-sm ${tab === k ? 'bg-white/10 text-ink' : 'text-muted'}`}>{l}</button>
        ))}
      </div>
      {tab === 'day' && <DayCloseView />}
      {tab === 'invoices' && <InvoicesView />}
      {tab === 'gst' && <GstView />}
    </section>
  );
}

function DayCloseView() {
  const [date, setDate] = useState(localDate());
  const q = useQuery({ queryKey: ['day-close', date], queryFn: () => api.get<DayClose>(`/api/v1/admin/reports/day-close?date=${date}`) });
  const d = q.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <Field label="Date">{(ids) => <Input {...ids} type="date" value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Button variant="glass" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</Button>
      </div>
      {q.isPending && <Spinner />}
      {q.error && <Alert>{errText(q.error)}</Alert>}
      {d && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {[['Collected', d.payments.collected], ['Refunded', d.payments.refunded], ['Net', d.payments.net]].map(([k, v]) => (
              <Card key={k} className="p-4"><p className="text-sm text-muted">{k}</p><p className="font-stat text-3xl">{rupees(v!)}</p></Card>
            ))}
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="mb-2 font-semibold">By payment method</h2>
              <table className="w-full text-sm"><tbody className="divide-y divide-line">
                {d.payments.byMethod.map((m) => (
                  <tr key={m.method}><td className="py-1.5">{m.method.charAt(0) + m.method.slice(1).toLowerCase()} <span className="text-muted">({m.count})</span></td><td className="text-right tabular-nums">{rupees(m.amount)}</td><td className="text-right text-muted">{Number(d.payments.refundsByMethod.find((r) => r.method === m.method)?.amount) ? `−${rupees(d.payments.refundsByMethod.find((r) => r.method === m.method)!.amount)}` : ''}</td></tr>
                ))}
              </tbody></table>
            </Card>
            <Card className="p-5">
              <h2 className="mb-2 font-semibold">Invoices & GST</h2>
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                <dt className="text-muted">Issued</dt><dd className="text-right">{d.invoices.issued}{d.invoices.cancelled ? ` (+${d.invoices.cancelled} cancelled)` : ''}</dd>
                <dt className="text-muted">Taxable value</dt><dd className="text-right">{rupees(d.invoices.taxable)}</dd>
                <dt className="text-muted">CGST + SGST</dt><dd className="text-right">{rupees(Number(d.invoices.cgst) + Number(d.invoices.sgst))}</dd>
                {Number(d.invoices.igst) > 0 && <><dt className="text-muted">IGST</dt><dd className="text-right">{rupees(d.invoices.igst)}</dd></>}
                <dt className="font-semibold">Invoice total</dt><dd className="text-right font-semibold">{rupees(d.invoices.total)}</dd>
              </dl>
            </Card>
            <Card className="p-5">
              <h2 className="mb-2 font-semibold">Gaming</h2>
              <p className="text-sm">{d.sessions.count} sessions ({d.sessions.walkIns} walk-ins) · {minutesLabel(d.sessions.playMinutes)} played{Number(d.sessions.overtime) > 0 ? ` · overtime ${rupees(d.sessions.overtime)}` : ''}</p>
              <h2 className="mb-2 mt-4 font-semibold">Discounts</h2>
              <p className="text-sm">{rupees(d.discounts.total)} total · offers & points {rupees(d.discounts.promotions)} · given at the counter {rupees(d.discounts.manual)}</p>
            </Card>
            <Card className="p-5">
              <h2 className="mb-2 font-semibold">Food sold · {rupees(d.food.total)}</h2>
              {d.food.items.length ? (
                <ul className="space-y-0.5 text-sm">{d.food.items.slice(0, 12).map((f) => <li key={f.name} className="flex justify-between"><span>{f.quantity} × {f.name}</span><span className="tabular-nums">{rupees(f.amount)}</span></li>)}</ul>
              ) : <p className="text-sm text-muted">No food orders.</p>}
            </Card>
          </div>
          <Card className="p-5">
            <h2 className="mb-2 font-semibold">Cash drawers</h2>
            {d.shifts.length ? (
              <table className="w-full text-sm"><thead className="text-left text-muted"><tr><th className="py-1">Staff</th><th>Hours</th><th className="text-right">Expected</th><th className="text-right">Counted</th><th className="text-right">Variance</th></tr></thead><tbody className="divide-y divide-line">
                {d.shifts.map((s) => <tr key={s.id}><td className="py-1.5">{s.staff}</td><td>{clock(s.openedAt)}–{s.closedAt ? clock(s.closedAt) : 'open'}</td><td className="text-right">{s.expectedCash ? rupees(s.expectedCash) : '—'}</td><td className="text-right">{s.countedCash ? rupees(s.countedCash) : '—'}</td><td className="text-right">{s.variance === null ? <Badge tone="brand">Open</Badge> : <Badge tone={Number(s.variance) === 0 ? 'success' : 'danger'}>{rupees(s.variance)}</Badge>}</td></tr>)}
              </tbody></table>
            ) : <p className="text-sm text-muted">No shifts.</p>}
            {Number(d.expenses.total) > 0 && <p className="mt-3 text-sm text-muted">Expenses: {d.expenses.items.map((e) => `${e.category} ${rupees(e.amount)}`).join(', ')}</p>}
          </Card>
        </>
      )}
    </div>
  );
}

function InvoicesView() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['invoices', q], queryFn: () => api.get<InvoiceRow[]>(`/api/v1/admin/invoices${q ? `?q=${encodeURIComponent(q)}` : ''}`) });
  const [cancel, setCancel] = useState<InvoiceRow | null>(null);
  const [reason, setReason] = useState('');
  const pdf = useMutation({ mutationFn: (id: string) => openPdf(`/api/v1/admin/invoices/${id}/pdf`) });
  const cancelM = useMutation({
    mutationFn: () => api.post(`/api/v1/admin/invoices/${cancel!.id}/cancel`, { reason }),
    onSuccess: () => {
      setCancel(null);
      setReason('');
      void qc.invalidateQueries({ queryKey: ['invoices'] });
    },
  });
  return (
    <div className="space-y-4">
      <Input aria-label="Search invoices" placeholder="Invoice number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" />
      {pdf.error && <Alert>{errText(pdf.error)}</Alert>}
      <DataTable
        rows={list.data}
        loading={list.isPending}
        empty="No invoices yet. They are issued automatically when a bill is settled."
        columns={[
          { header: 'Invoice', cell: (r) => <button type="button" className="text-cyan-300 underline-offset-4 hover:underline" onClick={() => pdf.mutate(r.id)}>{r.invoiceNumber}</button> },
          { header: 'Date', cell: (r) => new Date(r.issuedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) },
          { header: 'Customer', cell: (r) => r.buyerName ?? r.buyerPhone ?? 'Walk-in' },
          { header: 'Tax', cell: (r) => rupees(Number(r.cgst) + Number(r.sgst) + Number(r.igst)) },
          { header: 'Total', cell: (r) => rupees(r.total) },
          { header: 'Status', cell: (r) => (r.status === 'ISSUED' ? <Badge tone="success">Issued</Badge> : <Badge tone="danger">Cancelled</Badge>) },
          { header: '', cell: (r) => (r.status === 'ISSUED' && can('booking:refund') ? <Button size="sm" variant="ghost" onClick={() => setCancel(r)}>Cancel</Button> : null) },
        ]}
      />
      <Modal open={Boolean(cancel)} onClose={() => setCancel(null)} title={`Cancel ${cancel?.invoiceNumber ?? ''}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); cancelM.mutate(); }}>
          {cancelM.error && <Alert>{errText(cancelM.error)}</Alert>}
          <p className="text-sm text-muted">The number stays used (no gaps). Issue a corrected invoice from the bill afterwards.</p>
          <Field label="Reason">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          <Button type="submit" variant="danger" disabled={reason.trim().length < 3 || cancelM.isPending}>Cancel invoice</Button>
        </form>
      </Modal>
    </div>
  );
}

function GstView() {
  const { can } = useAuth();
  const first = new Date();
  first.setDate(1);
  const [from, setFrom] = useState(localDate(first));
  const [to, setTo] = useState(localDate());
  const q = useQuery({ queryKey: ['gst', from, to], queryFn: () => api.get<Gst>(`/api/v1/admin/reports/gst?from=${from}&to=${to}`) });
  const dl = useMutation({ mutationFn: () => downloadFile(`/api/v1/admin/reports/gst?from=${from}&to=${to}&format=csv`, `gst-invoices-${from}-to-${to}.csv`) });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From">{(ids) => <Input {...ids} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="To">{(ids) => <Input {...ids} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        {can('report:export') && <Button variant="glass" onClick={() => dl.mutate()} disabled={dl.isPending}><Download className="h-4 w-4" aria-hidden /> Invoice register (CSV)</Button>}
      </div>
      {(q.error || dl.error) && <Alert>{errText(q.error ?? dl.error)}</Alert>}
      {q.isPending && <Spinner />}
      {q.data && (
        <Card className="p-5">
          <table className="w-full text-sm">
            <caption className="mb-2 text-left text-muted">{q.data.totals.invoices} invoices{q.data.totals.cancelled ? `, ${q.data.totals.cancelled} cancelled (excluded)` : ''}</caption>
            <thead className="text-left text-muted"><tr><th className="py-1">GST rate</th><th className="text-right">Taxable value</th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right">IGST</th></tr></thead>
            <tbody className="divide-y divide-line">
              {q.data.byRate.map((r) => <tr key={r.ratePercent}><td className="py-1.5">{Number(r.ratePercent)}%</td><td className="text-right">{rupees(r.taxable)}</td><td className="text-right">{rupees(r.cgst)}</td><td className="text-right">{rupees(r.sgst)}</td><td className="text-right">{rupees(r.igst)}</td></tr>)}
              <tr className="font-semibold"><td className="py-1.5">Total</td><td className="text-right">{rupees(q.data.totals.taxable)}</td><td className="text-right">{rupees(q.data.totals.cgst)}</td><td className="text-right">{rupees(q.data.totals.sgst)}</td><td className="text-right">{rupees(q.data.totals.igst)}</td></tr>
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

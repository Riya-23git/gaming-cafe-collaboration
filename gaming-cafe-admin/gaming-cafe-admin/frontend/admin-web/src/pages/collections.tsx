import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Download, Printer } from 'lucide-react';
import { Alert, Button, Field, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, Loading, PageHeader, type Column } from '../components/kit.js';
import { downloadFile } from '../components/ops-kit.js';
import { DateRangeFilter, fmtDate, fmtDateTime, fmtMinutes, METHOD_LABEL, money, PaymentStatusBadge, rangeFor, ROLE_LABEL, Section, SOURCE_LABEL, StatCard, type DateRange } from '../components/admin-ui.js';

const METHODS = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'WALLET', 'ONLINE'] as const;
type M = (typeof METHODS)[number];
interface Report {
  from: string; to: string; generatedAt: string;
  totals: { collected: string; refunded: string; net: string; transactions: number; pendingRefunds: string; outstanding: string; outstandingCount: number };
  byMethod: Array<{ method: string; count: number; amount: string; refunded: string; net: string }>;
  daily: Array<{ date: string; collected: string; refunded: string; net: string; transactions: number; bookings: number } & Record<M, string>>;
  monthly: Array<{ month: string; collected: string; refunded: string; net: string; transactions: number; bookings: number }>;
  byStaff: Array<{ staffId: string | null; name: string; role: string | null; count: number; amount: string } & Record<M, string>>;
  bySource: Array<{ source: string; bookings: number; confirmed: number; cancelled: number; noShow: number; bookingValue: string; collected: string }>;
  bookingRevenue: { bookings: number; subtotal: string; discounts: string; total: string; paid: string; outstanding: string; cancelled: number; noShow: number; playedMinutes: number };
  outstanding: Array<{ id: string; bookingNumber: string; status: string; source: string; startAt: string; customerName: string | null; customerPhone: string | null; station: string; total: string; paid: string; outstanding: string; paymentStatus: string }>;
  refunds: Array<{ id: string; amount: string; status: string; reason: string; method: string; bookingNumber: string | null; bookingId: string | null; customerName: string | null; createdAt: string; processedAt: string | null; initiatedBy: string | null }>;
  transactions: Array<{ id: string; capturedAt: string; method: string; amount: string; reference: string | null; bookingNumber: string | null; bookingId: string | null; orderNumber: string | null; customer: string | null; collectedBy: string; purpose: string }>;
  utilization: Array<{ stationId: string; name: string; consoleType: string; bookedMinutes: number; openMinutes: number; percent: number; bookings: number; revenue: string }>;
}
interface Branch { id: string; name: string }

const TABS = [
  ['summary', 'Summary'], ['daily', 'Daily'], ['monthly', 'Monthly'], ['staff', 'Staff-wise'], ['source', 'Booking source'],
  ['outstanding', 'Outstanding'], ['refunds', 'Refunds'], ['stations', 'Station utilisation'], ['transactions', 'Transactions'],
] as const;
type Tab = (typeof TABS)[number][0];

const withId = <T,>(rows: T[], key: (r: T) => string) => rows.map((r) => ({ ...r, id: key(r) }));
const methodCols = <T extends Record<M, string>>(r: Report, rows: T[]): Array<Column<T & { id: string }>> =>
  METHODS.filter((m) => rows.some((x) => Number(x[m]) > 0) || r.byMethod.find((b) => b.method === m)?.count).map((m) => ({ header: METHOD_LABEL[m]!, cell: (x: T) => money(x[m]), className: 'text-right tabular-nums' }));

export function CollectionsPage() {
  const { can } = useAuth();
  const [range, setRange] = useState<DateRange>(() => rangeFor('month'));
  const [branchId, setBranchId] = useState('');
  const [tab, setTab] = useState<Tab>('summary');
  const [err, setErr] = useState<string | null>(null);
  const qs = `from=${range.from}&to=${range.to}${branchId ? `&branchId=${branchId}` : ''}`;
  const q = useQuery({ queryKey: ['collections', qs], queryFn: () => api.get<Report>(`/api/v1/admin/reports/collections?${qs}`) });
  const branches = useQuery({ queryKey: ['branches-lite'], queryFn: () => api.getPage<Branch[]>('/api/v1/admin/branches?pageSize=100').then((r) => r.data) });
  const exp = (format: 'xlsx' | 'csv' | 'pdf') => {
    setErr(null);
    downloadFile(`/api/v1/admin/reports/collections?${qs}&format=${format}`, `collections-${range.from}-to-${range.to}.${format}`).catch((e: unknown) => setErr(errText(e) ?? 'Export failed'));
  };
  return (
    <section aria-label="Reports">
      <PageHeader
        title="Reports"
        actions={can('report:export') && (
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button size="sm" variant="glass" onClick={() => exp('xlsx')}><Download className="h-4 w-4" aria-hidden /> Excel</Button>
            <Button size="sm" variant="glass" onClick={() => exp('pdf')}><Download className="h-4 w-4" aria-hidden /> PDF</Button>
            <Button size="sm" variant="ghost" onClick={() => exp('csv')}>CSV</Button>
            <Button size="sm" variant="ghost" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden /> Print</Button>
          </div>
        )}
      />
      <div className="rpt-filters mb-4 flex flex-wrap items-end gap-3 print:hidden">
        <DateRangeFilter value={range} onChange={setRange} />
        {branches.data && branches.data.length > 1 && (
          <Field label="Branch" className="w-48">{(ids) => <Select {...ids} value={branchId} onChange={(e) => setBranchId(e.target.value)}><option value="">All branches</option>{branches.data.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        )}
      </div>
      {err && <Alert className="mb-3">{err}</Alert>}
      <div role="tablist" aria-label="Report" className="rpt-tabs mb-4 print:hidden">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)} className={`rpt-tab ${tab === k ? 'is-on' : ''}`}>{l}</button>
        ))}
      </div>
      {q.isPending ? <div className="py-16 text-center"><Loading /></div> : q.error ? <Alert>{errText(q.error)}</Alert> : <Body r={q.data} tab={tab} />}
    </section>
  );
}

function Body({ r, tab }: { r: Report; tab: Tab }): ReactNode {
  const t = r.totals;
  if (tab === 'summary') {
    return (
      <>
        <div className="rpt-stats grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatCard label="Collected" value={money(t.collected)} hint={`${t.transactions} transactions`} />
          <StatCard label="Refunded" value={money(t.refunded)} hint={Number(t.pendingRefunds) ? `${money(t.pendingRefunds)} pending` : 'No refunds pending'} />
          <StatCard label="Net collection" value={money(t.net)} tone="success" hint="Collected − refunded" />
          <StatCard label="Outstanding" value={money(t.outstanding)} hint={`${t.outstandingCount} bookings with a balance`} tone={t.outstandingCount ? 'warning' : undefined} />
        </div>
        <div className="rpt-two mt-4 grid gap-4 lg:grid-cols-2">
          <Section title="By payment method">
            {(() => {
              const list = r.byMethod.filter((m) => m.count || Number(m.refunded));
              return list.length === 0 ? <p className="text-sm text-muted">No payments in this period.</p> : (
                <ul className="rpt-methods">
                  {list.map((m) => (
                    <li key={m.method}>
                      <div className="rpt-m-head">
                        <span className="rpt-m-name">{METHOD_LABEL[m.method] ?? m.method}</span>
                        <span className="rpt-m-count">{m.count} txn{m.count === 1 ? '' : 's'}</span>
                      </div>
                      <dl className="rpt-m-nums">
                        <div><dt>Collected</dt><dd>{money(m.amount)}</dd></div>
                        <div><dt>Refunded</dt><dd>{money(m.refunded)}</dd></div>
                        <div className="is-net"><dt>Net</dt><dd>{money(m.net)}</dd></div>
                      </dl>
                    </li>
                  ))}
                </ul>
              );
            })()}
          </Section>
          <Section title="Booking revenue (slots in this period)">
            <dl className="rpt-rev">
              {([
                ['Confirmed / played bookings', r.bookingRevenue.bookings],
                ['Gross value', money(r.bookingRevenue.subtotal)],
                ['Discounts', money(r.bookingRevenue.discounts)],
                ['Booking value', money(r.bookingRevenue.total)],
                ['Paid (net of refunds)', money(r.bookingRevenue.paid)],
                ['Still to collect', money(r.bookingRevenue.outstanding)],
                ['Cancelled / no-show', `${r.bookingRevenue.cancelled} / ${r.bookingRevenue.noShow}`],
                ['Hours booked', fmtMinutes(r.bookingRevenue.playedMinutes)],
              ] as Array<[string, ReactNode]>).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
          </Section>
        </div>
        <p className="mt-3 text-xs text-muted">Wallet top-ups are counted when the wallet is spent. Membership and tournament payments (no branch) are included only for all branches. Generated {fmtDateTime(r.generatedAt)}.</p>
      </>
    );
  }
  if (tab === 'daily') {
    return <DataTable rows={withId(r.daily, (d) => d.date)} columns={[{ header: 'Date', cell: (d) => fmtDate(d.date) }, ...methodCols(r, r.daily), { header: 'Collected', cell: (d) => money(d.collected), className: 'text-right tabular-nums' }, { header: 'Refunded', cell: (d) => money(d.refunded), className: 'text-right tabular-nums' }, { header: 'Net', cell: (d) => <strong>{money(d.net)}</strong>, className: 'text-right tabular-nums' }, { header: 'Bookings', cell: (d) => d.bookings, className: 'text-right' }]} />;
  }
  if (tab === 'monthly') {
    return <DataTable rows={withId(r.monthly, (m) => m.month)} columns={[{ header: 'Month', cell: (m) => new Date(`${m.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) }, { header: 'Transactions', cell: (m) => m.transactions, className: 'text-right' }, { header: 'Collected', cell: (m) => money(m.collected), className: 'text-right tabular-nums' }, { header: 'Refunded', cell: (m) => money(m.refunded), className: 'text-right tabular-nums' }, { header: 'Net', cell: (m) => <strong>{money(m.net)}</strong>, className: 'text-right tabular-nums' }, { header: 'Bookings', cell: (m) => m.bookings, className: 'text-right' }]} />;
  }
  if (tab === 'staff') {
    return <DataTable rows={withId(r.byStaff, (s) => s.staffId ?? 'online')} empty="No collections in this period." columns={[{ header: 'Collected by', cell: (s) => <><span className="block">{s.name}</span>{s.role && <span className="text-xs text-muted">{ROLE_LABEL[s.role] ?? s.role}</span>}</> }, { header: 'Txns', cell: (s) => s.count, className: 'text-right' }, ...methodCols(r, r.byStaff), { header: 'Total', cell: (s) => <strong>{money(s.amount)}</strong>, className: 'text-right tabular-nums' }]} />;
  }
  if (tab === 'source') {
    return <DataTable rows={withId(r.bySource, (s) => s.source)} columns={[{ header: 'Source', cell: (s) => SOURCE_LABEL[s.source] ?? s.source }, { header: 'Bookings', cell: (s) => s.bookings, className: 'text-right' }, { header: 'Confirmed / played', cell: (s) => s.confirmed, className: 'text-right' }, { header: 'Cancelled', cell: (s) => s.cancelled, className: 'text-right' }, { header: 'No-show', cell: (s) => s.noShow, className: 'text-right' }, { header: 'Booking value', cell: (s) => money(s.bookingValue), className: 'text-right tabular-nums' }, { header: 'Collected', cell: (s) => money(s.collected), className: 'text-right tabular-nums' }]} />;
  }
  if (tab === 'outstanding') {
    return <DataTable rows={r.outstanding} empty="Nothing outstanding." columns={[{ header: 'Slot', cell: (o) => fmtDateTime(o.startAt) }, { header: 'Booking', cell: (o) => <Link className="text-gold-300 hover:underline" to={`/bookings?open=${o.id}`}>{o.bookingNumber}</Link> }, { header: 'Customer', cell: (o) => <><span className="block">{o.customerName ?? '—'}</span><span className="text-xs text-muted">{o.customerPhone}</span></> }, { header: 'Station', cell: (o) => o.station }, { header: 'Source', cell: (o) => SOURCE_LABEL[o.source] ?? o.source }, { header: 'Total', cell: (o) => money(o.total), className: 'text-right tabular-nums' }, { header: 'Paid', cell: (o) => money(o.paid), className: 'text-right tabular-nums' }, { header: 'Due', cell: (o) => <strong className="text-amber-300">{money(o.outstanding)}</strong>, className: 'text-right tabular-nums' }, { header: 'Payment', cell: (o) => <PaymentStatusBadge status={o.paymentStatus} /> }]} />;
  }
  if (tab === 'refunds') {
    return <DataTable rows={r.refunds} empty="No refunds in this period." columns={[{ header: 'Requested', cell: (x) => fmtDateTime(x.createdAt) }, { header: 'Booking', cell: (x) => (x.bookingId ? <Link className="text-gold-300 hover:underline" to={`/bookings?open=${x.bookingId}`}>{x.bookingNumber}</Link> : '—') }, { header: 'Customer', cell: (x) => x.customerName ?? '—' }, { header: 'Method', cell: (x) => METHOD_LABEL[x.method] ?? x.method }, { header: 'Amount', cell: (x) => money(x.amount), className: 'text-right tabular-nums' }, { header: 'Status', cell: (x) => x.status.toLowerCase() }, { header: 'Reason', cell: (x) => <span className="text-xs">{x.reason}</span> }, { header: 'Approved by', cell: (x) => x.initiatedBy ?? '—' }]} />;
  }
  if (tab === 'stations') {
    return <DataTable rows={withId(r.utilization, (u) => u.stationId)} empty="No stations." columns={[{ header: 'Station', cell: (u) => <><span className="block">{u.name}</span><span className="text-xs text-muted">{u.consoleType}</span></> }, { header: 'Bookings', cell: (u) => u.bookings, className: 'text-right' }, { header: 'Booked', cell: (u) => fmtMinutes(u.bookedMinutes), className: 'text-right' }, { header: 'Open', cell: (u) => fmtMinutes(u.openMinutes), className: 'text-right' }, { header: 'Utilisation', cell: (u) => <span className="inline-flex items-center gap-2"><span className="h-1.5 w-20 rounded-full bg-white/5"><span className="block h-1.5 rounded-full bg-gold-400" style={{ width: `${u.percent}%` }} /></span>{u.percent}%</span> }, { header: 'Booking value', cell: (u) => money(u.revenue), className: 'text-right tabular-nums' }]} />;
  }
  return <DataTable rows={r.transactions} empty="No payments in this period." columns={[{ header: 'Time', cell: (x) => fmtDateTime(x.capturedAt) }, { header: 'Method', cell: (x) => METHOD_LABEL[x.method] ?? x.method }, { header: 'Amount', cell: (x) => money(x.amount), className: 'text-right tabular-nums' }, { header: 'Reference', cell: (x) => <span className="font-mono text-xs">{x.reference ?? '—'}</span> }, { header: 'For', cell: (x) => (x.bookingId ? <Link className="text-gold-300 hover:underline" to={`/bookings?open=${x.bookingId}`}>{x.bookingNumber}</Link> : x.orderNumber ?? x.purpose.toLowerCase().replace('_', ' ')) }, { header: 'Customer', cell: (x) => x.customer ?? '—' }, { header: 'Collected by', cell: (x) => x.collectedBy }]} />;
}

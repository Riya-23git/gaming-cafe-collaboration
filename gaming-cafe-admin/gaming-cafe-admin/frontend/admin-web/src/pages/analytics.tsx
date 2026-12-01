import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatINR } from '@gcs/shared';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { PageHeader } from '../components/kit.js';
import { downloadFile } from '../components/ops-kit.js';

type Kpis = Record<
  'collected' | 'refunded' | 'revenue' | 'gamingRevenue' | 'foodRevenue' | 'membershipRevenue' | 'tournamentRevenue' | 'discounts' | 'expenses' | 'netAfterExpenses' | 'cashVariance' | 'gst' | 'avgSpendPerCustomer',
  string
> &
  Record<'bookings' | 'sessions' | 'gamingHours' | 'occupancyPercent' | 'customers' | 'newCustomers' | 'returningCustomers' | 'repeatRatePercent', number>;
interface Analytics {
  from: string;
  to: string;
  kpis: Kpis;
  compare: null | { from: string; to: string; kpis: Kpis; change: Record<keyof Kpis, number | null> };
  series: Array<{ period: string; collected: string; refunded: string; revenue: string; gamingHours: number; sessions: number }>;
  byBranch: Array<{ branchId: string; branch: string; revenue: string; gamingHours: number; occupancyPercent: number }>;
  byStation: Array<{ stationId: string; station: string; consoleType: string; revenue: string; gamingHours: number; occupancyPercent: number }>;
  byConsole: Array<{ consoleType: string; stations: number; revenue: string; gamingHours: number }>;
  byMethod: Array<{ method: string; count: number; amount: string; refunded: string }>;
  food: Array<{ name: string; quantity: number; amount: string }>;
  discounts: Record<string, string>;
  expenses: Array<{ category: string; amount: string }>;
  cash: { shiftsClosed: number; shortShifts: number; variance: string };
  memberships: { revenue: string; sold: number };
  retention: { customers: number; new: number; returning: number; repeatRatePercent: number };
}

const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const shift = (iso: string, days: number) => localDate(new Date(Date.parse(`${iso}T12:00:00`) + days * 86_400_000));
const PRESETS: Array<[string, () => [string, string]]> = [
  ['Last 7 days', () => [shift(localDate(), -6), localDate()]],
  ['Last 30 days', () => [shift(localDate(), -29), localDate()]],
  ['This month', () => [`${localDate().slice(0, 8)}01`, localDate()]],
  ['Last 90 days', () => [shift(localDate(), -89), localDate()]],
];
const money = (v: string) => formatINR(v);
const tooltip = { background: 'var(--color-card)', border: '1px solid var(--gold-line)', borderRadius: 12 };
const DISCOUNT_LABEL: Record<string, string> = { coupons: 'Coupons', loyaltyPoints: 'Loyalty points', memberships: 'Memberships', counter: 'Counter discounts', food: 'Food discounts' };

function Kpi({ label, value, change, invert }: { label: string; value: string; change?: number | null; invert?: boolean }) {
  const good = change == null ? null : invert ? change < 0 : change > 0;
  return (
    <Card className="p-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 font-heading text-2xl font-bold">{value}</p>
      {change !== undefined && (
        <p className={`mt-1 text-xs ${change === null ? 'text-muted' : change === 0 ? 'text-muted' : good ? 'text-success' : 'text-danger'}`}>
          {change === null ? 'new (none before)' : change === 0 ? 'no change' : `${change > 0 ? '▲' : '▼'} ${Math.abs(change)}% vs previous`}
        </p>
      )}
    </Card>
  );
}

function Table({ title, head, rows }: { title: string; head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <Card className="overflow-x-auto p-5">
      <h2 className="font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing in this period.</p>
      ) : (
        <table className="mt-3 w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-muted">
            <tr>{head.map((h, i) => <th key={h} className={`pb-2 font-medium ${i ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r, i) => (
              <tr key={i}>{r.map((c, j) => <td key={j} className={`py-2 ${j ? 'text-right tabular-nums' : ''}`}>{c}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

/** Advanced reports (plan feature): KPIs with comparison, trends, breakdowns, and CSV / Excel / PDF exports. */
export function AnalyticsPage() {
  const { can } = useAuth();
  const [[from, to], setRange] = useState<[string, string]>(PRESETS[1]![1]());
  const [compare, setCompare] = useState<'previous' | 'last_year' | 'none'>('previous');
  const [groupBy, setGroupBy] = useState<'day' | 'week' | 'month'>('day');
  const [branchId, setBranchId] = useState('');
  const [exporting, setExporting] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const branches = useQuery({ queryKey: ['branches-all'], queryFn: () => api.get<Array<{ id: string; name: string }>>('/api/v1/admin/branches?pageSize=100') });
  const qs = new URLSearchParams({ from, to, compare, groupBy, ...(branchId ? { branchId } : {}) });
  const q = useQuery({ queryKey: ['analytics', qs.toString()], queryFn: () => api.get<Analytics>(`/api/v1/admin/reports/analytics?${qs}`), enabled: from <= to });

  const exportAs = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setExporting(format);
    setExportError(null);
    try {
      await downloadFile(`/api/v1/admin/reports/analytics?${qs}&format=${format}`, `report-${from}-to-${to}.${format}`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(null);
    }
  };

  const featureMissing = q.error instanceof ApiClientError && q.error.code === 'FEATURE_NOT_AVAILABLE';
  const d = q.data;
  const ch = (k: keyof Kpis) => (d?.compare ? d.compare.change[k] : undefined);
  return (
    <section aria-labelledby="an-title">
      <PageHeader
        title="Business reports"
        description="Every figure comes from recorded payments, refunds, sessions and invoices in your cafe’s timezone."
        actions={
          can('report:export') && d ? (
            <>
              {(['csv', 'xlsx', 'pdf'] as const).map((f) => (
                <Button key={f} variant="glass" size="sm" disabled={exporting !== null} onClick={() => void exportAs(f)}>
                  {exporting === f ? 'Preparing…' : f === 'xlsx' ? 'Excel' : f.toUpperCase()}
                </Button>
              ))}
            </>
          ) : undefined
        }
      />
      <Card className="mb-6 flex flex-wrap items-end gap-3 p-4">
        <div className="flex flex-wrap gap-1">
          {PRESETS.map(([label, fn]) => (
            <Button key={label} size="sm" variant={fn()[0] === from && fn()[1] === to ? 'primary' : 'ghost'} onClick={() => setRange(fn())}>{label}</Button>
          ))}
        </div>
        <Field label="From">{(ids) => <Input {...ids} type="date" value={from} max={to} onChange={(e) => setRange([e.target.value, to])} />}</Field>
        <Field label="To">{(ids) => <Input {...ids} type="date" value={to} min={from} max={localDate()} onChange={(e) => setRange([from, e.target.value])} />}</Field>
        <Field label="Compare with">
          {(ids) => (
            <Select {...ids} value={compare} onChange={(e) => setCompare(e.target.value as typeof compare)}>
              <option value="previous">Previous period</option>
              <option value="last_year">Same dates last year</option>
              <option value="none">No comparison</option>
            </Select>
          )}
        </Field>
        <Field label="Group by">
          {(ids) => (
            <Select {...ids} value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}>
              <option value="day">Day</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
            </Select>
          )}
        </Field>
        {(branches.data?.length ?? 0) > 1 && (
          <Field label="Branch">
            {(ids) => (
              <Select {...ids} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">All branches</option>
                {branches.data!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            )}
          </Field>
        )}
      </Card>
      {exportError && <Alert className="mb-4">{exportError}</Alert>}
      {featureMissing ? (
        <Alert tone="info">Business reports are part of a higher plan. See Subscription to upgrade.</Alert>
      ) : q.error ? (
        <Alert>{q.error.message}</Alert>
      ) : !d ? (
        <div className="grid place-items-center py-20"><Spinner className="h-6 w-6" /></div>
      ) : (
        <div className="space-y-6" aria-busy={q.isFetching}>
          {d.compare && <p className="text-xs text-muted">Compared with {d.compare.from} to {d.compare.to}.</p>}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Net revenue" value={money(d.kpis.revenue)} change={ch('revenue')} />
            <Kpi label="Gaming" value={money(d.kpis.gamingRevenue)} change={ch('gamingRevenue')} />
            <Kpi label="Food counter" value={money(d.kpis.foodRevenue)} change={ch('foodRevenue')} />
            <Kpi label="Memberships" value={money(d.kpis.membershipRevenue)} change={ch('membershipRevenue')} />
            <Kpi label="Gaming hours" value={String(d.kpis.gamingHours)} change={ch('gamingHours')} />
            <Kpi label="Occupancy" value={`${d.kpis.occupancyPercent}%`} change={ch('occupancyPercent')} />
            <Kpi label="Customers who played" value={String(d.kpis.customers)} change={ch('customers')} />
            <Kpi label="Repeat rate" value={`${d.kpis.repeatRatePercent}%`} change={ch('repeatRatePercent')} />
            <Kpi label="Refunded" value={money(d.kpis.refunded)} change={ch('refunded')} invert />
            <Kpi label="Discounts given" value={money(d.kpis.discounts)} change={ch('discounts')} invert />
            <Kpi label="Expenses" value={money(d.kpis.expenses)} change={ch('expenses')} invert />
            <Kpi label="Net after expenses" value={money(d.kpis.netAfterExpenses)} change={ch('netAfterExpenses')} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="font-semibold">Revenue</h2>
              <div className="mt-4 h-64" role="img" aria-label={`Net revenue by ${groupBy}: ${d.series.map((s) => `${s.period} ${s.revenue}`).join(', ')}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={d.series.map((s) => ({ ...s, revenue: Number(s.revenue) }))}>
                    <CartesianGrid stroke="var(--color-line)" vertical={false} />
                    <XAxis dataKey="period" stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v: string) => v.slice(5)} />
                    <YAxis stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v: number) => `₹${v}`} width={64} />
                    <Tooltip cursor={{ fill: 'rgba(246,196,83,0.08)' }} contentStyle={tooltip} formatter={(v) => [formatINR(Number(v ?? 0).toFixed(2)), 'Net revenue']} />
                    <Bar dataKey="revenue" fill="var(--brand-primary)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card className="p-5">
              <h2 className="font-semibold">Gaming hours</h2>
              <div className="mt-4 h-64" role="img" aria-label={`Gaming hours by ${groupBy}: ${d.series.map((s) => `${s.period} ${s.gamingHours}`).join(', ')}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={d.series}>
                    <CartesianGrid stroke="var(--color-line)" vertical={false} />
                    <XAxis dataKey="period" stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v: string) => v.slice(5)} />
                    <YAxis stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} width={40} />
                    <Tooltip contentStyle={tooltip} formatter={(v) => [`${String(v ?? 0)} h`, 'Gaming hours']} />
                    <Line dataKey="gamingHours" stroke="var(--brand-secondary, #ffe39a)" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Table title="Stations" head={['Station', 'Console', 'Booking revenue', 'Hours', 'Occupancy']} rows={d.byStation.map((s) => [s.station, s.consoleType, money(s.revenue), s.gamingHours, `${s.occupancyPercent}%`])} />
            <div className="space-y-6">
              <Table title="Consoles" head={['Console', 'Stations', 'Booking revenue', 'Hours']} rows={d.byConsole.map((c) => [c.consoleType, c.stations, money(c.revenue), c.gamingHours])} />
              {d.byBranch.length > 1 && <Table title="Branches" head={['Branch', 'Net revenue', 'Hours', 'Occupancy']} rows={d.byBranch.map((b) => [b.branch, money(b.revenue), b.gamingHours, `${b.occupancyPercent}%`])} />}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Table title="Payment methods" head={['Method', 'Payments', 'Collected', 'Refunded']} rows={d.byMethod.filter((m) => m.count || Number(m.refunded)).map((m) => [m.method, m.count, money(m.amount), money(m.refunded)])} />
            <Table title="Top food items" head={['Item', 'Qty', 'Sales']} rows={d.food.slice(0, 10).map((f) => [f.name, f.quantity, money(f.amount)])} />
            <Table title="Discounts" head={['Type', 'Amount']} rows={Object.entries(d.discounts).filter(([, v]) => Number(v)).map(([k, v]) => [DISCOUNT_LABEL[k] ?? k, money(v)])} />
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Table title="Expenses" head={['Category', 'Amount']} rows={d.expenses.map((e) => [e.category.toLowerCase().replace(/_/g, ' '), money(e.amount)])} />
            <Table title="Customers" head={['', 'Count']} rows={[['Played', d.retention.customers], ['New', d.retention.new], ['Returning', d.retention.returning], ['Repeat rate', `${d.retention.repeatRatePercent}%`], ['Average spend', money(d.kpis.avgSpendPerCustomer)]]} />
            <Table
              title="Cash, tax and memberships"
              head={['', 'Value']}
              rows={[
                ['Shifts closed', d.cash.shiftsClosed],
                ['Shifts short', d.cash.shortShifts],
                ['Drawer variance', money(d.cash.variance)],
                ['GST on invoices', money(d.kpis.gst)],
                ['Memberships sold', d.memberships.sold],
                ['Tournament entries', money(d.kpis.tournamentRevenue)],
              ]}
            />
          </div>
        </div>
      )}
    </section>
  );
}

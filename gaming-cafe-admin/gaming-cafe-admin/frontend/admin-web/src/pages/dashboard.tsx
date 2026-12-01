import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatINR } from '@gcs/shared';
import { Alert, Badge, Card } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText, Loading, PageHeader } from '../components/kit.js';
import { useLiveQueries } from '../services/live.js';

interface Dashboard {
  date: string;
  revenueToday: string;
  refundsToday: string;
  bookingsToday: number;
  activeSessions: number;
  stations: { total: number; available: number; inUse: number; maintenance: number; offline: number };
  occupancyPercent: number;
  pendingPayments: number;
  foodOrders: { today: number; open: number };
  newCustomers: number;
  lowStockItems: number;
  upcomingBookings: Array<{ id: string; bookingNumber: string; startAt: string; durationMinutes: number; players: number; status: string; customerName: string | null; station: { name: string }; user: { name: string | null; phone: string } | null }>;
  last7Days: Array<{ date: string; revenue: string; bookings: number }>;
  recentActivity: Array<{ id: string; action: string; actorType: string; createdAt: string }>;
}

function Kpi({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <Card className="p-5">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-2 font-stat text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </Card>
  );
}

export function DashboardPage() {
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/api/v1/admin/dashboard'), refetchInterval: 120_000 });
  // Bookings, sessions, payments and orders update the numbers live.
  useLiveQueries(['booking', 'session', 'payment', 'order', 'floor'], [['dashboard']]);
  if (q.isPending) return <Loading />;
  if (q.error) return <Alert>{errText(q.error)}</Alert>;
  const d = q.data;
  const chart = d.last7Days.map((x) => ({ day: new Date(`${x.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short' }), revenue: Number(x.revenue), bookings: x.bookings }));
  return (
    <section aria-label="Dashboard">
      <PageHeader title="Today" description={new Date(`${d.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })} />
      {d.lowStockItems > 0 && (
        <Alert tone="warning" className="mb-4">
          {d.lowStockItems} menu item{d.lowStockItems > 1 ? 's are' : ' is'} low on stock. <Link className="underline" to="/inventory">Review inventory</Link>
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Revenue" value={formatINR(d.revenueToday)} hint={d.refundsToday !== '0.00' ? `Refunds ${formatINR(d.refundsToday)}` : undefined} />
        <Kpi label="Bookings" value={d.bookingsToday} />
        <Kpi label="Active sessions" value={d.activeSessions} />
        <Kpi label="Occupancy" value={`${d.occupancyPercent}%`} hint="Booked time vs open hours" />
        <Kpi label="Stations available" value={`${d.stations.available}/${d.stations.total}`} hint={d.stations.maintenance ? `${d.stations.maintenance} in maintenance` : undefined} />
        <Kpi label="Pending payments" value={d.pendingPayments} />
        <Kpi label="Food orders" value={d.foodOrders.today} hint={`${d.foodOrders.open} open`} />
        <Kpi label="New customers" value={d.newCustomers} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        <Card className="p-5 lg:col-span-3">
          <h2 className="font-semibold">Last 7 days</h2>
          <div className="mt-4 h-64" role="img" aria-label={`Revenue for the last 7 days: ${chart.map((c) => `${c.day} ${c.revenue}`).join(', ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart}>
                <CartesianGrid stroke="var(--color-line)" vertical={false} />
                <XAxis dataKey="day" stroke="var(--color-muted)" fontSize={12} tickLine={false} axisLine={false} />
                <YAxis stroke="var(--color-muted)" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(v: number) => `₹${v}`} />
                <Tooltip cursor={{ fill: 'rgba(246,196,83,0.08)' }} contentStyle={{ background: 'var(--color-card)', border: '1px solid var(--gold-line)', borderRadius: 12 }} formatter={(v, n) => (n === 'revenue' ? [formatINR(Number(v ?? 0).toFixed(2)), 'Revenue'] : [String(v ?? 0), 'Bookings'])} />
                <Bar dataKey="revenue" fill="var(--brand-primary)" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5 lg:col-span-2">
          <h2 className="font-semibold">Upcoming bookings</h2>
          {d.upcomingBookings.length === 0 ? (
            <p className="mt-4 text-sm text-muted">No upcoming bookings.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line text-sm">
              {d.upcomingBookings.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 py-2">
                  <div>
                    <p>{new Date(b.startAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} · {b.station.name}</p>
                    <p className="text-xs text-muted">{b.user?.name ?? b.customerName ?? b.user?.phone ?? 'Walk-in'} · {b.durationMinutes} min · {b.players}p</p>
                  </div>
                  <Badge tone={b.status === 'CONFIRMED' ? 'success' : 'warning'}>{b.status.toLowerCase().replace('_', ' ')}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-6 p-5">
        <h2 className="font-semibold">Recent activity</h2>
        <ul className="mt-3 space-y-1.5 text-sm">
          {d.recentActivity.map((a) => (
            <li key={a.id} className="flex justify-between gap-3">
              <span className="font-mono text-xs text-brand-2">{a.action}</span>
              <span className="text-xs text-muted">{a.actorType.toLowerCase()} · {new Date(a.createdAt).toLocaleString('en-IN')}</span>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

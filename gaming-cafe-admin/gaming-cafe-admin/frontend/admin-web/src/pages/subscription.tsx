import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatINR } from '@gcs/shared';
import { Alert, Badge, Button, Card, Select, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText } from '../components/kit.js';

interface Billing {
  configured: boolean;
  locked: boolean;
  tenant: { status: string; trialEndsAt: string | null; suspendedForBilling: boolean; planId: string | null };
  subscription: null | {
    id: string;
    status: 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'GRACE' | 'CANCELLED' | 'EXPIRED';
    billingCycle: 'MONTHLY' | 'ANNUAL';
    plan: { id: string; code: string; name: string };
    hasRazorpay: boolean;
    currentPeriodEnd: string | null;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    cancelAtPeriodEnd: boolean;
  };
  plans: Array<{ code: string; name: string; description: string | null; monthlyPrice: string; annualPrice: string; limits: { branches: number; stations: number; staff: number }; purchasable: { MONTHLY: boolean; ANNUAL: boolean } }>;
  payments: Array<{ id: string; amount: string; status: 'PAID' | 'FAILED' | 'REFUNDED'; paidAt: string | null; failureReason: string | null; invoiceId: string | null; createdAt: string; periodStart: string | null; periodEnd: string | null }>;
}
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** Paying the platform: Razorpay subscription checkout (hosted page), plan changes, cancellation and payment history. */
function BillingSection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['billing'], queryFn: () => api.get<Billing>('/api/v1/admin/billing') });
  const [cycle, setCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [notice, setNotice] = useState<string | null>(null);
  const done = () => void qc.invalidateQueries({ queryKey: ['billing'] }).then(() => qc.invalidateQueries({ queryKey: ['subscription'] }));
  const checkout = useMutation({
    mutationFn: (planCode: string) => api.post<{ checkoutUrl: string | null }>('/api/v1/admin/billing/checkout', { planCode, cycle }),
    onSuccess: (r) => {
      if (r.checkoutUrl) window.open(r.checkoutUrl, '_blank', 'noopener');
      setNotice('Complete the payment on the Razorpay page that opened, then press "I have paid". Your plan activates as soon as Razorpay confirms it.');
      done();
    },
  });
  const change = useMutation({ mutationFn: ({ planCode, when }: { planCode: string; when: 'now' | 'cycle_end' }) => api.post('/api/v1/admin/billing/change', { planCode, cycle, when }), onSuccess: () => { setNotice('Plan change saved.'); done(); } });
  const cancel = useMutation({ mutationFn: () => api.post<{ serviceUntil: string | null }>('/api/v1/admin/billing/cancel', {}), onSuccess: (r) => { setNotice(`Cancelled. Everything keeps working until ${day(r.serviceUntil) || 'the end of the paid period'}.`); done(); } });
  const refresh = useMutation({ mutationFn: () => api.post<{ status: string }>('/api/v1/admin/billing/refresh', {}), onSuccess: (r) => { setNotice(r.status === 'active' ? 'Payment confirmed. Thank you!' : 'Razorpay has not confirmed the payment yet. Try again in a minute.'); done(); } });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{errText(q.error)}</Alert>;
  const b = q.data;
  const sub = b.subscription;
  const running = sub?.hasRazorpay && ['ACTIVE', 'PAST_DUE', 'GRACE'].includes(sub.status) && !sub.cancelAtPeriodEnd;
  const error = checkout.error ?? change.error ?? cancel.error ?? refresh.error;
  return (
    <Card className="space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Billing</h2>
        {sub?.hasRazorpay && <Button size="sm" variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate()}>I have paid / refresh status</Button>}
      </div>
      {b.locked && <Alert tone="warning">{b.tenant.suspendedForBilling ? 'Your cafe is paused because the subscription payment did not go through.' : 'Your free trial has ended.'} Your website and counter are offline until you pay. Pick a plan below.</Alert>}
      {sub?.status === 'PAST_DUE' || sub?.status === 'GRACE' ? <Alert tone="warning">The last renewal payment failed. Razorpay will retry; update your card or UPI mandate from the Razorpay link before {day(sub.graceEndsAt)} to avoid a pause.</Alert> : null}
      {sub && (
        <p className="text-sm">
          {sub.plan.name} · {sub.billingCycle === 'ANNUAL' ? 'yearly' : 'monthly'} · {sub.status.toLowerCase().replace('_', ' ')}
          {sub.currentPeriodEnd && ` · ${sub.cancelAtPeriodEnd ? 'ends' : 'renews'} ${day(sub.currentPeriodEnd)}`}
          {sub.status === 'TRIALING' && sub.trialEndsAt && ` · trial until ${day(sub.trialEndsAt)}`}
        </p>
      )}
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert>{errText(error)}</Alert>}
      {!b.configured ? (
        <Alert tone="info">Online payment for subscriptions is not set up on this platform yet. Contact support to renew or change your plan.</Alert>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <label htmlFor="cycle" className="text-sm text-muted">Billing</label>
            <Select id="cycle" value={cycle} onChange={(e) => setCycle(e.target.value as typeof cycle)} className="w-40">
              <option value="MONTHLY">Monthly</option>
              <option value="ANNUAL">Yearly</option>
            </Select>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {b.plans.map((p) => {
              const current = sub?.plan.code === p.code && sub.billingCycle === cycle && sub.status === 'ACTIVE';
              return (
                <li key={p.code} className={`rounded-2xl border p-4 ${current ? 'border-brand' : 'border-line'}`}>
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-semibold">{p.name}</p>
                    <p className="font-heading text-xl font-bold">{formatINR(cycle === 'ANNUAL' ? p.annualPrice : p.monthlyPrice)}<span className="text-xs font-normal text-muted">/{cycle === 'ANNUAL' ? 'year' : 'month'}</span></p>
                  </div>
                  <p className="mt-1 text-xs text-muted">{p.limits.branches} branches · {p.limits.stations} stations · {p.limits.staff} staff</p>
                  {p.description && <p className="mt-2 text-sm text-muted">{p.description}</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {current ? (
                      <Badge tone="success">current plan</Badge>
                    ) : !p.purchasable[cycle] ? (
                      <span className="text-xs text-muted">Not available {cycle === 'ANNUAL' ? 'yearly' : 'monthly'} online</span>
                    ) : running ? (
                      <>
                        <Button size="sm" disabled={change.isPending} onClick={() => window.confirm(`Switch to ${p.name} now? Razorpay adjusts the charge for the rest of this period.`) && change.mutate({ planCode: p.code, when: 'now' })}>Switch now</Button>
                        <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ planCode: p.code, when: 'cycle_end' })}>At next renewal</Button>
                      </>
                    ) : (
                      <Button size="sm" disabled={checkout.isPending} onClick={() => checkout.mutate(p.code)}>{checkout.isPending && checkout.variables === p.code ? 'Opening Razorpay…' : 'Subscribe'}</Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {running && (
            <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => window.confirm('Cancel the subscription? It stays active until the end of the period you paid for.') && cancel.mutate()}>
              Cancel subscription
            </Button>
          )}
        </>
      )}
      <div>
        <h3 className="font-semibold">Payments</h3>
        {b.payments.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No subscription payments yet.</p>
        ) : (
          <table className="mt-2 w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted"><tr><th className="pb-1">Date</th><th className="pb-1">Period</th><th className="pb-1 text-right">Amount</th><th className="pb-1 text-right">Status</th></tr></thead>
            <tbody className="divide-y divide-line">
              {b.payments.map((p) => (
                <tr key={p.id}>
                  <td className="py-2">{day(p.paidAt ?? p.createdAt)}</td>
                  <td className="py-2 text-muted">{p.periodStart ? `${day(p.periodStart)} to ${day(p.periodEnd)}` : ''}</td>
                  <td className="py-2 text-right tabular-nums">{formatINR(p.amount)}</td>
                  <td className="py-2 text-right"><Badge tone={p.status === 'PAID' ? 'success' : p.status === 'FAILED' ? 'danger' : 'muted'}>{p.status.toLowerCase()}</Badge>{p.failureReason && <p className="text-xs text-muted">{p.failureReason}</p>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

interface Subscription {
  status: string;
  trialEndsAt: string | null;
  plan: { code: string; name: string; monthlyPrice: string; annualPrice: string } | null;
  subscription: { status: string; billingCycle: string } | null;
  features: Record<string, boolean>;
  limits: { maxBranches: number; maxStations: number; maxStaff: number } | null;
  usage: { branches: number; stations: number; staff: number };
}

function Meter({ label, used, max }: { label: string; used: number; max: number }) {
  const pct = Math.min(100, Math.round((used / max) * 100));
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="text-muted">
          {used} / {max}
        </span>
      </div>
      <div className="mt-1.5 h-2 rounded-full bg-elevated" role="progressbar" aria-valuenow={used} aria-valuemax={max} aria-label={label}>
        <div className={`h-2 rounded-full ${pct >= 90 ? 'bg-warning' : 'bg-brand'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function SubscriptionPage() {
  const q = useQuery({ queryKey: ['subscription'], queryFn: () => api.get<Subscription>('/api/v1/admin/subscription') });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const s = q.data;
  const daysLeft = s.trialEndsAt ? Math.ceil((Date.parse(s.trialEndsAt) - Date.now()) / 86_400_000) : null;
  return (
    <section className="max-w-3xl space-y-6" aria-labelledby="sub-title">
      <h1 id="sub-title" className="text-2xl font-bold">Subscription</h1>
      <BillingSection />
      <Card className="p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold">{s.plan?.name ?? 'No plan'}</h2>
          <Badge tone={s.status === 'ACTIVE' ? 'success' : s.status === 'TRIAL' ? 'brand' : 'warning'}>{s.status.toLowerCase()}</Badge>
        </div>
        {s.plan && <p className="mt-2 text-muted">{formatINR(s.plan.monthlyPrice)} / month · {formatINR(s.plan.annualPrice)} / year</p>}
        {daysLeft !== null && s.status === 'TRIAL' && <p className="mt-2 text-sm">{daysLeft > 0 ? `${daysLeft} days left in your free trial.` : 'Your trial has ended.'}</p>}
      </Card>
      {s.limits && (
        <Card className="space-y-4 p-6">
          <h2 className="font-semibold">Usage</h2>
          <Meter label="Branches" used={s.usage.branches} max={s.limits.maxBranches} />
          <Meter label="Gaming stations" used={s.usage.stations} max={s.limits.maxStations} />
          <Meter label="Staff accounts" used={s.usage.staff} max={s.limits.maxStaff} />
        </Card>
      )}
      <Card className="p-6">
        <h2 className="font-semibold">Included features</h2>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {Object.entries(s.features).map(([k, on]) => (
            <li key={k} className={`text-sm ${on ? '' : 'text-muted line-through'}`}>
              {on ? '✓' : '✕'} {k.replace(/([A-Z])/g, ' $1').toLowerCase()}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

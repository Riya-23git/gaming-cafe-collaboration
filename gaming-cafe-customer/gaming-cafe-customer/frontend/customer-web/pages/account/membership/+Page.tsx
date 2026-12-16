import { useCallback, useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { Alert, Badge, Button } from '@gcs/ui';
import { api, ApiClientError } from '../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { errorText, payOnline } from '../../../src/services/pay.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDate, inr } from '../../../src/lib/format.js';
import { newIdempotencyKey, type OnlineCheckout } from '../../../src/services/razorpay.js';
import type { Data } from './+data.js';

interface Plan {
  id: string;
  name: string;
  description: string | null;
  price: string;
  durationDays: number;
  discountPercent: string;
  includedHours: string;
  benefits: string[];
  isGamePass?: boolean;
}
interface Mine {
  id: string;
  plan: string;
  isGamePass?: boolean;
  status: 'ACTIVE' | 'UPCOMING' | 'EXPIRED' | 'CANCELLED';
  discountPercent: string;
  includedHours: string;
  hoursRemaining: string;
  startsAt: string;
  endsAt: string;
  price: string;
}
const TONE = { ACTIVE: 'success', UPCOMING: 'brand', EXPIRED: 'muted', CANCELLED: 'muted' } as const;
const hours = (h: string) => `${Number(h).toLocaleString('en-IN', { maximumFractionDigits: 2 })} h`;

/** Memberships: what the customer has (hours left, end date) and buying or renewing a plan (wallet or online). */
export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [data, setData] = useState<{ plans: Plan[]; mine: Mine[] } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const load = useCallback(
    () =>
      api.get<{ plans: Plan[]; mine: Mine[] }>('/api/v1/me/memberships').then(setData, (e) => {
        if (e instanceof ApiClientError && e.status === 403) setUnavailable(true);
        else setMsg({ tone: 'danger', text: errorText(e) });
      }),
    [],
  );
  useEffect(() => void (profile && load()), [profile, load]);
  if (!profile || (!data && !unavailable)) return <Loading />;
  const tz = site.tenant.timezone;
  if (unavailable || !data)
    return (
      <AccountShell title="Membership">
        <Meta title="Membership" noindex />
        <p className="text-muted">Memberships are not sold online at this cafe. Ask at the counter.</p>
      </AccountShell>
    );

  const buy = async (plan: Plan, method: 'WALLET' | 'ONLINE') => {
    setBusy(`${plan.id}:${method}`);
    setMsg(null);
    try {
      const r = await api.post<OnlineCheckout | { method: 'WALLET'; status: 'ACTIVE' }>('/api/v1/me/memberships', { planId: plan.id, method }, { 'Idempotency-Key': newIdempotencyKey() });
      const done = r.method === 'WALLET' ? true : await payOnline(r, site.branding?.primaryColor ?? '#8B5CF6');
      if (done) {
        setMsg({ tone: 'success', text: `${plan.name} is yours. Your benefits apply from your next booking.` });
        await load();
      }
    } catch (e) {
      setMsg({ tone: 'danger', text: errorText(e, 'Purchase failed') });
    } finally {
      setBusy(null);
    }
  };

  // Game passes are shown on the website as an offer and sold at the counter, not bought here.
  const plans = data.plans.filter((p) => !p.isGamePass);
  const current = data.mine.filter((m) => m.status === 'ACTIVE' || m.status === 'UPCOMING');
  const past = data.mine.filter((m) => m.status === 'EXPIRED' || m.status === 'CANCELLED');
  const wallet = Number(profile.walletBalance);
  return (
    <AccountShell title="Membership">
      <Meta title="Membership" noindex />
      {msg && <Alert tone={msg.tone} className="mb-6">{msg.text}</Alert>}

      {current.length > 0 ? (
        <div className="grid gap-4 md:grid-cols-2">
          {current.map((m) => (
            <section key={m.id} aria-label={m.plan} className="rounded-[1.75rem] border border-line bg-card p-6">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-2xl font-bold">{m.plan}</h2>
                <Badge tone={TONE[m.status]}>{m.status === 'UPCOMING' ? `Starts ${fmtDate(m.startsAt, tz)}` : m.isGamePass ? 'Game pass' : 'Active'}</Badge>
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-4">
                <div>
                  <dt className="text-sm text-muted">Hours left</dt>
                  <dd className="font-stat text-4xl font-bold">{hours(m.hoursRemaining)}</dd>
                  {Number(m.includedHours) > 0 && <dd className="text-xs text-muted">{m.isGamePass ? `of ${hours(m.includedHours)} on this pass` : `${hours(m.includedHours)} added with each purchase`}</dd>}
                </div>
                <div>
                  <dt className="text-sm text-muted">Valid until</dt>
                  <dd className="font-stat text-2xl font-bold">{fmtDate(m.endsAt, tz)}</dd>
                </div>
              </dl>
              {Number(m.discountPercent) > 0 && <p className="mt-4 text-sm">{Number(m.discountPercent)}% off every booking.</p>}
              {Number(m.hoursRemaining) > 0 && <p className="mt-1 text-sm text-muted">{m.isGamePass ? "To use your pass hours, ask the staff at the cafe counter when you book." : 'Use your hours at checkout with "Use membership hours".'}</p>}
            </section>
          ))}
        </div>
      ) : (
        <p className="text-muted">You don’t have a membership yet.</p>
      )}

      <section aria-labelledby="plans-title" className="mt-10">
        <h2 id="plans-title" className="text-lg font-semibold">{current.length ? 'Renew or add a plan' : 'Plans'}</h2>
        {plans.length === 0 ? (
          <p className="mt-3 text-muted">This cafe has no membership plans right now.</p>
        ) : (
          <ul className="mt-4 grid gap-4 md:grid-cols-2">
            {plans.map((p) => (
              <li key={p.id} className="flex flex-col rounded-2xl border border-line p-5">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-xl font-bold">{p.name}</h3>
                  <p className="font-stat text-2xl font-bold">{inr(p.price)}</p>
                </div>
                <p className="text-sm text-muted">{p.durationDays} days</p>
                <ul className="mt-3 space-y-1 text-sm">
                  {Number(p.includedHours) > 0 && <li>{hours(p.includedHours)} of play included</li>}
                  {Number(p.discountPercent) > 0 && <li>{Number(p.discountPercent)}% off bookings</li>}
                  {(Array.isArray(p.benefits) ? p.benefits : []).map((b) => <li key={b}>{b}</li>)}
                </ul>
                {p.description && <p className="mt-3 text-sm text-muted">{p.description}</p>}
                <div className="mt-auto flex flex-wrap gap-2 pt-5">
                  <Button disabled={busy !== null} onClick={() => void buy(p, 'ONLINE')}>{busy === `${p.id}:ONLINE` ? 'Opening payment…' : 'Pay online'}</Button>
                  <Button variant="glass" disabled={busy !== null || wallet < Number(p.price)} title={wallet < Number(p.price) ? `Wallet balance ${inr(profile.walletBalance)}` : undefined} onClick={() => void buy(p, 'WALLET')}>
                    {busy === `${p.id}:WALLET` ? 'Paying…' : 'Pay from wallet'}
                  </Button>
                </div>
                {current.some((m) => m.plan === p.name) && <p className="mt-2 text-xs text-muted">Buying the same plan again extends it and adds its hours.</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {past.length > 0 && (
        <section aria-labelledby="past-title" className="mt-10">
          <h2 id="past-title" className="text-lg font-semibold">Past memberships</h2>
          <ul className="mt-3 divide-y divide-line/60 rounded-2xl border border-line">
            {past.map((m) => (
              <li key={m.id} className="flex justify-between gap-4 px-5 py-3 text-sm">
                <span>{m.plan}</span>
                <span className="text-muted">{fmtDate(m.startsAt, tz)} to {fmtDate(m.endsAt, tz)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </AccountShell>
  );
}

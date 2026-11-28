import { useCallback, useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { Alert, Button } from '@gcs/ui';
import { api, ApiClientError } from '../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDate, inr } from '../../../src/lib/format.js';
import { newIdempotencyKey, openCheckout, type OnlineCheckout } from '../../../src/services/razorpay.js';
import type { Data } from './+data.js';

interface Wallet {
  balance: string;
  topupAvailable: boolean;
  transactions: Array<{ id: string; type: 'TOPUP' | 'DEBIT' | 'REFUND' | 'CASHBACK' | 'ADJUST'; amount: string; balanceAfter: string; reason: string | null; createdAt: string; booking: { id: string; bookingNumber: string } | null }>;
}
const TYPE: Record<string, string> = { TOPUP: 'Top-up', DEBIT: 'Paid', REFUND: 'Refund', CASHBACK: 'Cashback', ADJUST: 'Adjustment by cafe' };
const PRESETS = ['200', '500', '1000'];

export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [w, setW] = useState<Wallet | null>(null);
  const [amount, setAmount] = useState('500');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const load = useCallback(() => api.get<Wallet>('/api/v1/me/wallet').then(setW), []);
  useEffect(() => void (profile && load()), [profile, load]);
  if (!profile || !w) return <Loading />;

  const topup = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const order = await api.post<OnlineCheckout>('/api/v1/me/wallet/topup', { amount }, { 'Idempotency-Key': newIdempotencyKey() });
      const r = await openCheckout(order, site.branding?.primaryColor ?? '#8B5CF6');
      if (r) {
        await api.post('/api/v1/me/payments/verify', r);
        setMsg({ tone: 'success', text: `${inr(Number(amount).toFixed(2))} added to your wallet.` });
        await load();
      }
    } catch (e) {
      setMsg({ tone: 'danger', text: e instanceof ApiClientError || e instanceof Error ? e.message : 'Top-up failed' });
    } finally {
      setBusy(false);
    }
  };

  const tz = site.tenant.timezone;
  return (
    <AccountShell title="Wallet">
      <Meta title="Wallet" noindex />
      <section className="rounded-[1.75rem] border border-line bg-card p-6 md:p-8">
        <p className="text-sm text-muted">Balance</p>
        <p className="mt-1 font-stat text-6xl font-bold leading-none">{inr(w.balance)}</p>
        <p className="mt-3 text-sm text-muted">Use it to pay for bookings at checkout. Refunds can also come back here.</p>
        {w.topupAvailable ? (
          <div className="mt-6">
            <p className="mb-2 text-sm font-medium">Add money</p>
            <div className="flex flex-wrap items-center gap-2">
              {PRESETS.map((p) => (
                <button key={p} type="button" aria-pressed={amount === p} onClick={() => setAmount(p)} className={`rounded-full border px-4 py-2 font-stat text-lg ${amount === p ? 'border-brand-2 bg-brand-2/10' : 'border-line'}`}>
                  {inr(`${p}.00`)}
                </button>
              ))}
              <label className="sr-only" htmlFor="topup-amount">Other amount</label>
              <input id="topup-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 5))} className="w-28 rounded-xl border border-line bg-bg/70 px-3 py-2 outline-none focus:border-brand-2" />
              <Button disabled={busy || Number(amount) < 50} onClick={() => void topup()}>{busy ? 'Opening payment…' : `Add ${inr(`${Number(amount) || 0}.00`)}`}</Button>
            </div>
            <p className="mt-2 text-xs text-muted">Between ₹50 and ₹50,000.</p>
          </div>
        ) : (
          <p className="mt-6 text-sm text-muted">Online top-up is not available at this cafe yet. Ask at the counter.</p>
        )}
        {msg && <Alert tone={msg.tone} className="mt-5">{msg.text}</Alert>}
      </section>

      <section aria-labelledby="hist-title" className="mt-8">
        <h2 id="hist-title" className="text-lg font-semibold">History</h2>
        {w.transactions.length === 0 ? (
          <p className="mt-3 text-muted">No wallet activity yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line/60 rounded-2xl border border-line">
            {w.transactions.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-4 px-5 py-4">
                <span className="min-w-0">
                  <span className="block font-medium">{TYPE[t.type] ?? t.type}{t.booking ? `, ${t.booking.bookingNumber}` : ''}</span>
                  <span className="block truncate text-sm text-muted">{fmtDate(t.createdAt, tz, { day: 'numeric', month: 'short', year: 'numeric' })}{t.reason ? `, ${t.reason}` : ''}</span>
                </span>
                <span className={`font-stat text-xl font-bold ${t.amount.startsWith('-') ? '' : 'text-brand-3'}`}>{t.amount.startsWith('-') ? `−${inr(t.amount.slice(1))}` : `+${inr(t.amount)}`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AccountShell>
  );
}

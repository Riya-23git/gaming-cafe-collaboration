import { useCallback, useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { Alert, Badge, Button } from '@gcs/ui';
import { api, ApiClientError } from '../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { errorText, payOnline } from '../../../src/services/pay.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDateTime, inr } from '../../../src/lib/format.js';
import { newIdempotencyKey, type OnlineCheckout } from '../../../src/services/razorpay.js';
import type { Data } from './+data.js';

interface Reg {
  id: string;
  status: 'PENDING_PAYMENT' | 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED' | 'CHECKED_IN' | 'DISQUALIFIED';
  gamerTag: string | null;
  createdAt: string;
  holdExpiresAt?: string | null;
  tournament: { id: string; title: string; slug: string; startsAt: string; registrationClosesAt: string; entryFee: string; format: string; status: string };
  team: { name: string; members: Array<{ name: string }> } | null;
}
const LABEL: Record<Reg['status'], [string, 'success' | 'warning' | 'muted' | 'danger' | 'brand']> = {
  CONFIRMED: ['Registered', 'success'],
  CHECKED_IN: ['Checked in', 'success'],
  PENDING_PAYMENT: ['Payment pending', 'warning'],
  WAITLISTED: ['Waitlist', 'brand'],
  CANCELLED: ['Cancelled', 'muted'],
  DISQUALIFIED: ['Disqualified', 'danger'],
};

export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [rows, setRows] = useState<Reg[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const load = useCallback(
    () =>
      api.get<Reg[]>('/api/v1/me/tournaments').then(setRows, (e) => {
        if (e instanceof ApiClientError && e.status === 403) setUnavailable(true);
      }),
    [],
  );
  useEffect(() => void (profile && load()), [profile, load]);
  if (!profile || (!rows && !unavailable)) return <Loading />;
  const tz = site.tenant.timezone;

  const act = async (r: Reg, what: 'pay' | 'wallet' | 'cancel') => {
    if (what === 'cancel' && !window.confirm(`Cancel your entry for ${r.tournament.title}?${Number(r.tournament.entryFee) && r.status === 'CONFIRMED' ? ' The entry fee is refunded.' : ''}`)) return;
    setBusy(r.id);
    setMsg(null);
    try {
      if (what === 'cancel') {
        const c = await api.post<{ refunded: string }>(`/api/v1/me/tournament-registrations/${r.id}/cancel`, {});
        setMsg({ tone: 'success', text: Number(c.refunded) ? `Cancelled. ${inr(c.refunded)} is on its way back.` : 'Cancelled.' });
      } else {
        const p = await api.post<{ status: 'CONFIRMED' | 'PENDING_PAYMENT'; checkout?: OnlineCheckout }>(`/api/v1/me/tournament-registrations/${r.id}/pay`, { method: what === 'wallet' ? 'WALLET' : 'ONLINE' }, { 'Idempotency-Key': newIdempotencyKey() });
        if (p.status === 'CONFIRMED' || (p.checkout && (await payOnline(p.checkout, site.branding?.primaryColor ?? '#8B5CF6')))) setMsg({ tone: 'success', text: `You are registered for ${r.tournament.title}.` });
      }
      await load();
    } catch (e) {
      setMsg({ tone: 'danger', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <AccountShell title="My tournaments">
      <Meta title="My tournaments" noindex />
      {msg && <Alert tone={msg.tone} className="mb-6">{msg.text}</Alert>}
      {unavailable ? (
        <p className="text-muted">Online tournament registration is not available at this cafe.</p>
      ) : rows!.length === 0 ? (
        <p className="text-muted">
          You have not entered any tournaments. <a href="/tournaments" className="text-brand-2 underline underline-offset-2 hover:no-underline">See what’s coming up</a>.
        </p>
      ) : (
        <ul className="space-y-4">
          {rows!.map((r) => {
            const [label, tone] = LABEL[r.status];
            const open = new Date(r.tournament.registrationClosesAt) > new Date();
            return (
              <li key={r.id} className="rounded-2xl border border-line p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <a href={`/tournaments/${r.tournament.slug}`} className="text-lg font-semibold hover:underline">{r.tournament.title}</a>
                    <p className="text-sm text-muted">{fmtDateTime(r.tournament.startsAt, tz)}{r.gamerTag ? ` · as ${r.gamerTag}` : ''}{r.team ? ` · team ${r.team.name}` : ''}</p>
                  </div>
                  <Badge tone={tone}>{label}</Badge>
                </div>
                {r.status === 'WAITLISTED' && (
                  <p className="mt-3 text-sm text-muted">
                    We’ll message you on WhatsApp if a slot opens. Then take it on the{' '}
                    <a href={`/tournaments/${r.tournament.slug}`} className="text-brand-2 underline underline-offset-2 hover:no-underline">tournament page</a> (first come, first served).
                  </p>
                )}
                <div className="mt-4 flex flex-wrap gap-2">
                  {r.status === 'PENDING_PAYMENT' && (
                    <>
                      <Button disabled={busy === r.id} onClick={() => void act(r, 'pay')}>Pay {inr(r.tournament.entryFee)}</Button>
                      <Button variant="glass" disabled={busy === r.id || Number(profile.walletBalance) < Number(r.tournament.entryFee)} onClick={() => void act(r, 'wallet')}>Pay from wallet</Button>
                    </>
                  )}
                  {['CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED'].includes(r.status) && open && (
                    <Button variant="ghost" disabled={busy === r.id} onClick={() => void act(r, 'cancel')}>Cancel entry</Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </AccountShell>
  );
}

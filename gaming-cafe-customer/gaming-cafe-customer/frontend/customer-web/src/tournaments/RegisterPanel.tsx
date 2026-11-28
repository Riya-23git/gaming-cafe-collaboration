import { useEffect, useState } from 'react';
import { navigate } from 'vike/client/router';
import type { CustomerProfile } from '@gcs/types';
import { Alert, Button, Field, Input } from '@gcs/ui';
import { api } from '../services/api.js';
import { errorText, payOnline } from '../services/pay.js';
import { inr } from '../lib/format.js';
import { newIdempotencyKey, type OnlineCheckout } from '../services/razorpay.js';

interface Props {
  tournament: { id: string; slug: string; title: string; entryFee: string; format: string; teamSize: number };
  color: string;
}
type Result = { status: 'CONFIRMED' | 'WAITLISTED' | 'PENDING_PAYMENT'; registrationId: string; checkout?: OnlineCheckout };

/** Online tournament registration: gamer tag, team (for team events), wallet or online entry fee. */
export function RegisterPanel({ tournament: t, color }: Props) {
  const [profile, setProfile] = useState<CustomerProfile | null | undefined>(undefined);
  const [gamerTag, setGamerTag] = useState('');
  const [teamName, setTeamName] = useState('');
  const [members, setMembers] = useState<string[]>(() => Array.from({ length: Math.max(0, t.teamSize - 1) }, () => ''));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);
  useEffect(() => void api.refresh().then((s) => setProfile(s?.profile ?? null)), []);
  const fee = Number(t.entryFee);
  const team = t.format === 'TEAM';

  if (profile === undefined) return null;
  if (profile === null)
    return (
      <Button className="mt-6 w-full" onClick={() => void navigate(`/login?next=${encodeURIComponent(`/tournaments/${t.slug}`)}`)}>
        Sign in to register
      </Button>
    );

  const submit = async (method: 'WALLET' | 'ONLINE') => {
    setBusy(true);
    setMsg(null);
    try {
      const body = { gamerTag, method, ...(team ? { teamName, teamMembers: members.filter((m) => m.trim()).map((name) => ({ name })) } : {}) };
      const r = await api.post<Result>(`/api/v1/me/tournaments/${t.id}/register`, body, { 'Idempotency-Key': newIdempotencyKey() });
      if (r.status === 'WAITLISTED') setMsg({ tone: 'info', text: 'All slots are taken. You are on the waitlist and will get a WhatsApp message if a slot opens.' });
      else if (r.status === 'CONFIRMED') setMsg({ tone: 'success', text: 'You are registered. See you there!' });
      else if (r.checkout && (await payOnline(r.checkout, color))) setMsg({ tone: 'success', text: 'Payment received. You are registered.' });
      else setMsg({ tone: 'info', text: 'Your slot is held for 15 minutes. Finish paying from My tournaments.' });
    } catch (e) {
      setMsg({ tone: 'danger', text: errorText(e, 'Registration failed') });
    } finally {
      setBusy(false);
    }
  };

  if (msg && msg.tone !== 'danger')
    return (
      <div className="mt-6 space-y-3">
        <Alert tone={msg.tone}>{msg.text}</Alert>
        <a href="/account/tournaments" className="block text-center text-sm text-brand-2 hover:underline">My tournaments</a>
      </div>
    );
  const valid = gamerTag.trim().length >= 2 && (!team || (teamName.trim().length >= 2 && members.filter((m) => m.trim()).length === t.teamSize - 1));
  return (
    <form className="mt-6 space-y-4" onSubmit={(e) => e.preventDefault()}>
      <Field label="Your gamer tag">{(ids) => <Input {...ids} value={gamerTag} maxLength={40} onChange={(e) => setGamerTag(e.target.value)} />}</Field>
      {team && (
        <>
          <Field label="Team name">{(ids) => <Input {...ids} value={teamName} maxLength={80} onChange={(e) => setTeamName(e.target.value)} />}</Field>
          {members.map((m, i) => (
            <Field key={i} label={`Teammate ${i + 2}`}>
              {(ids) => <Input {...ids} value={m} maxLength={80} onChange={(e) => setMembers((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))} />}
            </Field>
          ))}
        </>
      )}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {fee > 0 ? (
        <div className="grid gap-2">
          <Button type="button" disabled={!valid || busy} onClick={() => void submit('ONLINE')}>{busy ? 'Please wait…' : `Pay ${inr(t.entryFee)} and register`}</Button>
          <Button type="button" variant="glass" disabled={!valid || busy || Number(profile.walletBalance) < fee} onClick={() => void submit('WALLET')}>
            Pay from wallet ({inr(profile.walletBalance)})
          </Button>
        </div>
      ) : (
        <Button type="button" className="w-full" disabled={!valid || busy} onClick={() => void submit('ONLINE')}>{busy ? 'Please wait…' : 'Register for free'}</Button>
      )}
    </form>
  );
}

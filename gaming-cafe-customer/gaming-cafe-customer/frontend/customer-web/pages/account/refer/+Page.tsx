import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Field, Input } from '@gcs/ui';
import { api } from '../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { errorText } from '../../../src/services/pay.js';
import { Meta } from '../../../src/components/Meta.js';

interface Summary {
  code: string;
  shareUrl: string;
  invited: number;
  rewarded: number;
  pointsEarned: number;
  rewards: { referrerPoints: number; refereePoints: number };
  canApplyCode: boolean;
  referred: boolean;
}

/** Refer a friend: share your link; both of you earn points after their first paid session. */
export default function Page() {
  const profile = useCustomer();
  const [s, setS] = useState<Summary | null>(null);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const load = useCallback(() => api.get<Summary>('/api/v1/me/referral').then(setS), []);
  useEffect(() => void (profile && load()), [profile, load]);
  if (!profile || !s) return <Loading />;

  const share = async () => {
    const text = `Play at my favourite gaming cafe and we both get points: ${s.shareUrl}`;
    if (navigator.share) {
      try {
        await navigator.share({ text, url: s.shareUrl });
        return;
      } catch {
        /* closed */
      }
    }
    await navigator.clipboard.writeText(s.shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <AccountShell title="Refer a friend">
      <Meta title="Refer a friend" noindex />
      <section className="rounded-[1.75rem] border border-line bg-card p-6 md:p-8">
        <p className="text-muted">
          {s.rewards.referrerPoints > 0 || s.rewards.refereePoints > 0
            ? `When a friend signs up with your link and finishes their first paid session, you get ${s.rewards.referrerPoints} points and they get ${s.rewards.refereePoints}.`
            : 'Share your link with friends who game.'}
        </p>
        <p className="mt-5 text-sm text-muted">Your code</p>
        <p className="font-stat text-5xl font-bold tracking-wider">{s.code}</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button onClick={() => void share()}>Share link</Button>
          <a className="text-sm text-brand-2 hover:underline" href={`https://wa.me/?text=${encodeURIComponent(`Play at my favourite gaming cafe and we both get points: ${s.shareUrl}`)}`} target="_blank" rel="noopener">
            Send on WhatsApp
          </a>
          {copied && <span role="status" className="text-sm text-brand-3">Link copied</span>}
        </div>
        <dl className="mt-8 grid grid-cols-3 gap-3">
          {[
            ['Friends joined', s.invited],
            ['Rewarded', s.rewarded],
            ['Points earned', s.pointsEarned],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-line p-4">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="font-stat text-3xl font-bold">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="apply-title" className="mt-8">
        <h2 id="apply-title" className="text-lg font-semibold">Got a friend’s code?</h2>
        {s.referred ? (
          <p className="mt-2 text-muted">You joined with a friend’s code. Your points arrive after your first paid session.</p>
        ) : s.canApplyCode ? (
          <form
            className="mt-3 flex max-w-md items-end gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setMsg(null);
              try {
                await api.post('/api/v1/me/referral', { code });
                setMsg({ tone: 'success', text: 'Code applied. Your points arrive after your first paid session.' });
                await load();
              } catch (err) {
                setMsg({ tone: 'danger', text: errorText(err) });
              }
            }}
          >
            <Field label="Friend’s code" className="flex-1">{(ids) => <Input {...ids} value={code} maxLength={16} onChange={(e) => setCode(e.target.value.toUpperCase())} />}</Field>
            <Button type="submit" disabled={code.length < 4}>Apply</Button>
          </form>
        ) : (
          <p className="mt-2 text-muted">Codes can only be used before your first visit.</p>
        )}
        {msg && <Alert tone={msg.tone} className="mt-4">{msg.text}</Alert>}
      </section>
    </AccountShell>
  );
}

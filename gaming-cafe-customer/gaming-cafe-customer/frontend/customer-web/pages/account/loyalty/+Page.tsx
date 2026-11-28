import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { api } from '../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDate, inr } from '../../../src/lib/format.js';
import type { Data } from './+data.js';

interface Loyalty {
  points: number;
  pointValue: string;
  pointsPer100: number;
  maxRedeemPercent: number;
  transactions: Array<{ id: string; type: string; points: number; balanceAfter: number; reason: string | null; createdAt: string }>;
}

export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [l, setL] = useState<Loyalty | null>(null);
  useEffect(() => void (profile && api.get<Loyalty>('/api/v1/me/loyalty').then(setL)), [profile]);
  if (!profile || !l) return <Loading />;
  const worth = (l.points * Number(l.pointValue)).toFixed(2);
  return (
    <AccountShell title="Points">
      <Meta title="Points" noindex />
      <section className="rounded-[1.75rem] border border-line bg-card p-6 md:p-8">
        <p className="text-sm text-muted">Your points</p>
        <p className="mt-1 font-stat text-6xl font-bold leading-none">{l.points}</p>
        <p className="mt-2 text-muted">Worth {inr(worth)} on your next booking.</p>
        <ul className="mt-5 space-y-1 text-sm text-muted">
          {l.pointsPer100 > 0 && <li>Earn {l.pointsPer100} points for every ₹100 you pay.</li>}
          <li>Each point is worth {inr(l.pointValue)}; use up to {l.maxRedeemPercent}% of a bill at checkout.</li>
        </ul>
      </section>
      <section aria-labelledby="pts-title" className="mt-8">
        <h2 id="pts-title" className="text-lg font-semibold">History</h2>
        {l.transactions.length === 0 ? (
          <p className="mt-3 text-muted">No points activity yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line/60 rounded-2xl border border-line">
            {l.transactions.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-4 px-5 py-4">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{t.reason ?? t.type}</span>
                  <span className="block text-sm text-muted">{fmtDate(t.createdAt, site.tenant.timezone)}</span>
                </span>
                <span className={`font-stat text-xl font-bold ${t.points > 0 ? 'text-brand-3' : ''}`}>{t.points > 0 ? `+${t.points}` : `−${-t.points}`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AccountShell>
  );
}

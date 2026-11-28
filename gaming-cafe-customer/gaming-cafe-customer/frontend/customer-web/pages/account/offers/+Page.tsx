import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { api } from '../../../src/services/api.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDate, inr } from '../../../src/lib/format.js';
import type { Data } from './+data.js';

interface Offer {
  id: string;
  code: string;
  description: string | null;
  type: 'PERCENT' | 'FLAT';
  value: string;
  maxDiscount: string | null;
  minOrderAmount: string | null;
  validTo: string | null;
}

/** Personal offers (birthday and other one-off codes) the customer can still use. */
export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [rows, setRows] = useState<Offer[] | null>(null);
  useEffect(() => void (profile && api.get<Offer[]>('/api/v1/me/offers').then(setRows)), [profile]);
  if (!profile || !rows) return <Loading />;
  const tz = site.tenant.timezone;
  return (
    <AccountShell title="My offers">
      <Meta title="My offers" noindex />
      {rows.length === 0 ? (
        <p className="text-muted">
          No personal offers right now. <a href="/offers" className="text-brand-2 underline underline-offset-2 hover:no-underline">See the cafe’s current offers</a>.
        </p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {rows.map((o) => (
            <li key={o.id} className="rounded-2xl border border-dashed border-brand-2/60 bg-card p-5">
              <p className="font-stat text-3xl font-bold">{o.type === 'PERCENT' ? `${Number(o.value)}% off` : `${inr(o.value)} off`}</p>
              {o.description && <p className="mt-1 text-sm">{o.description}</p>}
              <p className="mt-4 text-xs uppercase tracking-widest text-muted">Code</p>
              <p className="font-stat text-2xl tracking-wider">{o.code}</p>
              <p className="mt-3 text-xs text-muted">
                {[o.maxDiscount && `Up to ${inr(o.maxDiscount)}`, o.minOrderAmount && Number(o.minOrderAmount) > 0 && `on bookings over ${inr(o.minOrderAmount)}`, o.validTo && `valid till ${fmtDate(o.validTo, tz)}`, 'one use'].filter(Boolean).join(' · ')}
              </p>
              <a href="/book" className="mt-4 inline-block text-sm font-semibold text-brand-2 hover:underline">Book and apply at checkout</a>
            </li>
          ))}
        </ul>
      )}
    </AccountShell>
  );
}

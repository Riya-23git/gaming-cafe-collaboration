import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { api } from '../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { STATUS_LABEL, statusTone, type BookingSummary } from '../../../src/account/types.js';
import { Meta } from '../../../src/components/Meta.js';
import { consoleLabel, durationLabel, fmtDateTime, inr } from '../../../src/lib/format.js';
import type { Data } from './+data.js';

export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [scope, setScope] = useState<'upcoming' | 'past'>('upcoming');
  const [rows, setRows] = useState<BookingSummary[] | null>(null);
  useEffect(() => {
    if (!profile) return;
    setRows(null);
    void api.get<BookingSummary[]>(`/api/v1/me/bookings?scope=${scope}`).then(setRows, () => setRows([]));
  }, [profile, scope]);
  if (!profile) return <Loading />;
  const tz = site.tenant.timezone;
  return (
    <AccountShell title="My bookings">
      <Meta title="My bookings" noindex />
      <div role="tablist" aria-label="Which bookings" className="flex gap-2">
        {(['upcoming', 'past'] as const).map((s) => (
          <button key={s} role="tab" aria-selected={scope === s} type="button" onClick={() => setScope(s)} className={`rounded-full border px-4 py-2 text-sm ${scope === s ? 'border-brand-2 text-ink' : 'border-line text-muted'}`}>
            {s === 'upcoming' ? 'Upcoming' : 'Past'}
          </button>
        ))}
      </div>
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <div className="mt-8 rounded-[1.75rem] border border-dashed border-line p-8 text-center">
          <p className="text-muted">{scope === 'upcoming' ? 'No upcoming bookings.' : 'No past bookings yet.'}</p>
          <a href="/book" className="mt-4 inline-block rounded-xl bg-brand-action px-5 py-3 font-semibold text-on-brand">Book a station</a>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {rows.map((b) => (
            <li key={b.id}>
              <a href={`/account/bookings/${b.id}`} className="grid grid-cols-[1fr_auto] items-center gap-4 rounded-2xl border border-line bg-card p-5 transition-colors hover:border-brand-2">
                <span className="min-w-0">
                  <span className="block truncate text-lg font-semibold">{b.station.name}</span>
                  <span className="block text-sm text-muted">
                    {fmtDateTime(b.startAt, tz)}, {durationLabel(b.durationMinutes)}, {consoleLabel(b.station.consoleType)}
                  </span>
                  <span className="mt-1 block text-xs text-muted">{b.bookingNumber}</span>
                </span>
                <span className="text-right">
                  <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${statusTone(b.status)}`}>{STATUS_LABEL[b.status]}</span>
                  <span className="mt-2 block font-stat text-xl font-bold">{inr(b.total)}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </AccountShell>
  );
}

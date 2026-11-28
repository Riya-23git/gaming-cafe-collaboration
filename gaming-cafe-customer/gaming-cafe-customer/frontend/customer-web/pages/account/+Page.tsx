import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { navigate } from 'vike/client/router';
import type { CustomerProfile } from '@gcs/types';
import { Alert, Button, Card, Checkbox, Field, Input, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../../src/services/api.js';
import { ReviewPrompt } from '../../src/components/ReviewPrompt.js';
import { AccountShell, Loading } from '../../src/account/AccountShell.js';
import { STATUS_LABEL, statusTone, type BookingStatus } from '../../src/account/types.js';
import { Meta } from '../../src/components/Meta.js';
import { fmtDateTime, inr } from '../../src/lib/format.js';
import { mmss, useCountdown } from '../../src/lib/useCountdown.js';
import type { Data } from './+data.js';

interface Dashboard {
  upcoming: { id: string; bookingNumber: string; status: BookingStatus; startAt: string; endAt: string; holdExpiresAt: string | null; station: { name: string; consoleType: string }; branch: { name: string } } | null;
  gamingMinutes: number;
  completedBookings: number;
  walletBalance: string;
  loyaltyPoints: number;
  membership: { name: string; endsAt: string } | null;
  recent: Array<{ id: string; bookingNumber: string; status: BookingStatus; startAt: string; station: { name: string } }>;
}

/** Account overview: next booking, real totals, profile, recovery email, reviews and sign-out. */
export default function Page() {
  const { site } = useData<Data>();
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [state, setState] = useState<'loading' | 'ready'>('loading');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [emailReq, setEmailReq] = useState<string | null>(null);
  const [emailCode, setEmailCode] = useState('');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [dob, setDob] = useState('');

  useEffect(() => {
    void api.refresh().then(async (s) => {
      if (!s) return navigate(`/login?next=${encodeURIComponent('/account')}`);
      void api.get<Dashboard>('/api/v1/me/dashboard').then(setDash, () => undefined);
      setProfile(s.profile);
      setName(s.profile.name ?? '');
      setDob(s.profile.dateOfBirth ?? '');
      setState('ready');
    });
  }, []);

  const fail = (err: unknown) => setMsg({ tone: 'danger', text: err instanceof ApiClientError ? err.message : 'Something went wrong' });

  if (state === 'loading' || !profile) return <Loading label="Loading your account" />;

  const tz = site.tenant.timezone;
  return (
    <AccountShell title={`Hi${profile.name ? `, ${profile.name}` : ''}`}>
      <Meta title="My account" noindex />
      <p className="-mt-6 text-muted">{profile.phone}</p>
      {msg && <Alert tone={msg.tone} className="mt-6">{msg.text}</Alert>}

      {dash ? <NextBooking b={dash.upcoming} tz={tz} /> : <Spinner className="mt-8 h-5 w-5" label="Loading" />}

      {dash && (
        <dl className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Hours played" value={(dash.gamingMinutes / 60).toFixed(dash.gamingMinutes % 60 ? 1 : 0)} />
          <Stat label="Points" value={String(dash.loyaltyPoints)} href="/account/loyalty" />
          <Stat label="Wallet" value={inr(dash.walletBalance)} href="/account/wallet" />
          <Stat label="Membership" value={dash.membership ? dash.membership.name : 'None'} small />
        </dl>
      )}

      {dash && dash.recent.length > 0 && (
        <section aria-labelledby="recent-title" className="mt-10">
          <div className="flex items-baseline justify-between">
            <h2 id="recent-title" className="text-lg font-semibold">Previous bookings</h2>
            <a href="/account/bookings" className="text-sm text-brand-2 hover:underline">All bookings</a>
          </div>
          <ul className="mt-3 divide-y divide-line/60 rounded-2xl border border-line">
            {dash.recent.map((b) => (
              <li key={b.id}>
                <a href={`/account/bookings/${b.id}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-bg-2">
                  <span>
                    <span className="block font-medium">{b.station.name}</span>
                    <span className="text-sm text-muted">{fmtDateTime(b.startAt, tz)}</span>
                  </span>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusTone(b.status)}`}>{STATUS_LABEL[b.status]}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Card className="mt-6 space-y-4 p-6">
        <h2 className="font-semibold">Profile</h2>
        <Field label="Name">{(ids) => <Input {...ids} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Button
          disabled={!name.trim()}
          onClick={async () => {
            try {
              setProfile(await api.patch<CustomerProfile>('/api/v1/me', { name: name.trim() }));
              setMsg({ tone: 'success', text: 'Saved' });
            } catch (e) {
              fail(e);
            }
          }}
        >
          Save
        </Button>
      </Card>

      <Card className="mt-6 space-y-4 p-6">
        <h2 className="font-semibold">Messages and birthday</h2>
        <Checkbox
          label="Booking updates on WhatsApp (confirmations, reminders, receipts)"
          checked={profile.whatsappOptIn}
          onChange={async (e) => {
            try {
              setProfile(await api.patch<CustomerProfile>('/api/v1/me', { whatsappOptIn: e.target.checked }));
            } catch (err) {
              fail(err);
            }
          }}
        />
        <Checkbox
          label="Offers and news from the cafe on WhatsApp (you can reply STOP any time)"
          checked={profile.marketingConsent}
          disabled={!profile.whatsappOptIn}
          onChange={async (e) => {
            try {
              setProfile(await api.patch<CustomerProfile>('/api/v1/me', { marketingConsent: e.target.checked }));
            } catch (err) {
              fail(err);
            }
          }}
        />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Date of birth" hint="For a birthday treat. Only the cafe sees it." className="min-w-56">
            {(ids) => <Input {...ids} type="date" value={dob} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDob(e.target.value)} />}
          </Field>
          <Button
            variant="glass"
            disabled={dob === (profile.dateOfBirth ?? '')}
            onClick={async () => {
              try {
                setProfile(await api.patch<CustomerProfile>('/api/v1/me', { dateOfBirth: dob || null }));
                setMsg({ tone: 'success', text: 'Saved' });
              } catch (err) {
                fail(err);
              }
            }}
          >
            Save birthday
          </Button>
        </div>
      </Card>

      <Card className="mt-6 space-y-4 p-6">
        <h2 className="font-semibold">Recovery email</h2>
        <p className="text-sm text-muted">{profile.emailVerified ? `Verified: ${profile.email}` : 'Add an email so you can still sign in if WhatsApp is unavailable.'}</p>
        {!emailReq ? (
          <div className="flex gap-3">
            <Input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            <Button
              variant="glass"
              onClick={async () => {
                try {
                  setEmailReq((await api.post<{ requestId: string }>('/api/v1/me/email', { email })).requestId);
                } catch (e) {
                  fail(e);
                }
              }}
            >
              Verify
            </Button>
          </div>
        ) : (
          <div className="flex gap-3">
            <Input aria-label="Code from email" inputMode="numeric" value={emailCode} onChange={(e) => setEmailCode(e.target.value)} placeholder="6-digit code" />
            <Button
              onClick={async () => {
                try {
                  setProfile(await api.post<CustomerProfile>('/api/v1/me/email/verify', { requestId: emailReq, code: emailCode }));
                  setEmailReq(null);
                  setMsg({ tone: 'success', text: 'Email verified' });
                } catch (e) {
                  fail(e);
                }
              }}
            >
              Confirm
            </Button>
          </div>
        )}
      </Card>

      <ReviewPrompt timeZone={site.tenant.timezone} />

      <Button variant="ghost" className="mt-8" onClick={async () => { await api.logout(); await navigate('/'); }}>
        Sign out
      </Button>
    </AccountShell>
  );
}

function Stat({ label, value, href, small }: { label: string; value: string; href?: string; small?: boolean }) {
  const inner = (
    <>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={`mt-1 font-stat font-bold leading-none ${small ? 'truncate text-xl' : 'text-3xl'}`}>{value}</dd>
    </>
  );
  return href ? <a href={href} className="rounded-2xl border border-line bg-card p-5 hover:border-brand-2">{inner}</a> : <div className="rounded-2xl border border-line bg-card p-5">{inner}</div>;
}

function NextBooking({ b, tz }: { b: Dashboard['upcoming']; tz: string }) {
  const left = useCountdown(b && (b.status === 'HELD' || b.status === 'PENDING_PAYMENT') ? b.holdExpiresAt : null);
  if (!b) {
    return (
      <section className="mt-8 rounded-[1.75rem] border border-dashed border-line p-8">
        <h2 className="text-xl font-semibold">No upcoming bookings</h2>
        <a href="/book" className="mt-4 inline-block rounded-xl bg-brand-action px-5 py-3 font-semibold text-on-brand">Book a station</a>
      </section>
    );
  }
  const holding = b.status === 'HELD' || b.status === 'PENDING_PAYMENT';
  return (
    <section aria-labelledby="next-title" className="mt-8 rounded-[1.75rem] border border-line bg-card p-6 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="next-title" className="text-sm text-muted">Next booking</h2>
          <p className="mt-1 text-2xl font-bold">{b.station.name}</p>
          <p className="mt-1 text-lg">{fmtDateTime(b.startAt, tz)}</p>
          <p className="text-sm text-muted">{b.branch.name}, {b.bookingNumber}</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${statusTone(b.status)}`}>{STATUS_LABEL[b.status]}</span>
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        {holding ? (
          <a href={`/checkout?booking=${b.id}`} className="rounded-xl bg-brand-action px-5 py-3 font-semibold text-on-brand">
            Pay now{left !== null ? ` (${mmss(left)} left)` : ''}
          </a>
        ) : (
          <a href={`/account/bookings/${b.id}`} className="rounded-xl bg-brand-action px-5 py-3 font-semibold text-on-brand">Show check-in code</a>
        )}
        <a href={`/account/bookings/${b.id}`} className="rounded-xl border border-line px-5 py-3 hover:border-brand-2">Details</a>
      </div>
    </section>
  );
}

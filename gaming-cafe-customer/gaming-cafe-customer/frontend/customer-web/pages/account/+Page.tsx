import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { navigate } from 'vike/client/router';
import type { CustomerProfile } from '@gcs/types';
import { Alert, Button, Checkbox, Input, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../../src/services/api.js';
import { ReviewPrompt } from '../../src/components/ReviewPrompt.js';
import { AccountShell, Loading } from '../../src/account/AccountShell.js';
import { STATUS_LABEL, statusTone, type BookingStatus } from '../../src/account/types.js';
import { Meta } from '../../src/components/Meta.js';
import { fmtDate, fmtDateTime, fmtTime, inr } from '../../src/lib/format.js';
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
  const first = (profile.name ?? '').trim();
  const initial = (first[0] ?? '🎮').toUpperCase();
  const save = async (patch: Record<string, unknown>, text = 'Saved') => {
    try {
      setProfile(await api.patch<CustomerProfile>('/api/v1/me', patch));
      setMsg({ tone: 'success', text });
    } catch (e) {
      fail(e);
    }
  };
  return (
    <AccountShell title="My account">
      <Meta title="My account" noindex />

      {/* Who is signed in */}
      <section className="acx-hero" aria-label="Your profile">
        <span className="acx-avatar" aria-hidden>{initial}</span>
        <div className="min-w-0 flex-1">
          <p className="acx-hello">Welcome back</p>
          <p className="acx-name">{first || 'Gamer'}</p>
          <p className="acx-sub">📱 {profile.phone}{dash?.membership ? <> · <span className="acx-badge">👑 {dash.membership.name}</span></> : null}</p>
        </div>
        <a href="/book" className="acx-btn acx-btn-gold acx-hero-cta">🎮 Book a station</a>
      </section>

      {msg && <Alert tone={msg.tone} className="mt-5">{msg.text}</Alert>}

      {dash ? <NextBooking b={dash.upcoming} tz={tz} /> : <Spinner className="mt-8 h-5 w-5" label="Loading" />}

      {dash && (
        <dl className="acx-stats" aria-label="Your totals">
          <Stat icon="⏱️" label="Hours played" value={(dash.gamingMinutes / 60).toFixed(dash.gamingMinutes % 60 ? 1 : 0)} hint={`${dash.completedBookings} game${dash.completedBookings === 1 ? '' : 's'} done`} />
          <Stat icon="⭐" label="Points" value={String(dash.loyaltyPoints)} href="/account/loyalty" hint="Use on your next booking" />
          <Stat icon="👛" label="Wallet" value={inr(dash.walletBalance)} href="/account/wallet" hint="Money you can spend here" />
          <Stat icon="👑" label="Membership" value={dash.membership ? dash.membership.name : 'None'} href="/account/membership" hint={dash.membership ? `Valid till ${fmtDate(dash.membership.endsAt, tz)}` : 'See plans'} small />
        </dl>
      )}

      <section aria-labelledby="quick-title" className="mt-10">
        <h2 id="quick-title" className="acx-h2">What do you want to do?</h2>
        <ul className="acx-links">
          {QUICK.map(([href, icon, title, text]) => (
            <li key={href}>
              <a href={href} className="acx-link">
                <span className="acx-link-ic" aria-hidden>{icon}</span>
                <span className="min-w-0">
                  <span className="acx-link-t">{title}</span>
                  <span className="acx-link-d">{text}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      {dash && dash.recent.length > 0 && (
        <section aria-labelledby="recent-title" className="mt-10">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="recent-title" className="acx-h2">Previous bookings</h2>
            <a href="/account/bookings" className="acx-more">See all →</a>
          </div>
          <ul className="acx-list">
            {dash.recent.map((b) => (
              <li key={b.id}>
                <a href={`/account/bookings/${b.id}`} className="acx-row">
                  <span className="acx-row-ic" aria-hidden>🎮</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{b.station.name}</span>
                    <span className="block text-sm text-muted">{fmtDateTime(b.startAt, tz)}</span>
                  </span>
                  <span className={`acx-pill ${statusTone(b.status)}`}>{STATUS_LABEL[b.status]}</span>
                  <span className="acx-chev" aria-hidden>›</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="acx-h2 mt-10">Your details</h2>
      <div className="acx-grid">
        <section className="acx-panel" aria-labelledby="p-name">
          <h3 id="p-name" className="acx-h3">👤 Your name</h3>
          <p className="acx-help">This name is shown on your bookings and receipts.</p>
          <div className="acx-inline">
            <Input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
            <Button disabled={!name.trim() || name.trim() === (profile.name ?? '')} onClick={() => void save({ name: name.trim() })}>Save</Button>
          </div>
        </section>

        <section className="acx-panel" aria-labelledby="p-bday">
          <h3 id="p-bday" className="acx-h3">🎂 Birthday</h3>
          <p className="acx-help">Get a birthday treat from the cafe. Only the cafe sees it.</p>
          <div className="acx-inline">
            <Input aria-label="Date of birth" type="date" value={dob} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDob(e.target.value)} />
            <Button variant="glass" disabled={dob === (profile.dateOfBirth ?? '')} onClick={() => void save({ dateOfBirth: dob || null })}>Save</Button>
          </div>
        </section>

        <section className="acx-panel" aria-labelledby="p-wa">
          <h3 id="p-wa" className="acx-h3">💬 WhatsApp messages</h3>
          <p className="acx-help">Choose what we send you on WhatsApp.</p>
          <div className="space-y-3">
            <Checkbox label="Booking updates (confirmation, reminder, receipt)" checked={profile.whatsappOptIn} onChange={(e) => void save({ whatsappOptIn: e.target.checked })} />
            <Checkbox label="Offers and news (reply STOP any time)" checked={profile.marketingConsent} disabled={!profile.whatsappOptIn} onChange={(e) => void save({ marketingConsent: e.target.checked })} />
          </div>
        </section>

        <section className="acx-panel" aria-labelledby="p-mail">
          <h3 id="p-mail" className="acx-h3">✉️ Backup email</h3>
          <p className="acx-help">{profile.emailVerified ? <>✅ Verified: <strong className="break-all text-ink">{profile.email}</strong></> : 'Add an email so you can still sign in if WhatsApp is not working.'}</p>
          {!emailReq ? (
            <div className="acx-inline">
              <Input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
              <Button variant="glass" disabled={!email.includes('@')} onClick={async () => { try { setEmailReq((await api.post<{ requestId: string }>('/api/v1/me/email', { email })).requestId); setMsg({ tone: 'success', text: 'We sent a 6-digit code to your email' }); } catch (e) { fail(e); } }}>Send code</Button>
            </div>
          ) : (
            <div className="acx-inline">
              <Input aria-label="Code from email" inputMode="numeric" value={emailCode} onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit code" />
              <Button disabled={emailCode.length !== 6} onClick={async () => { try { setProfile(await api.post<CustomerProfile>('/api/v1/me/email/verify', { requestId: emailReq, code: emailCode })); setEmailReq(null); setMsg({ tone: 'success', text: 'Email verified' }); } catch (e) { fail(e); } }}>Confirm</Button>
            </div>
          )}
        </section>
      </div>

      <ReviewPrompt timeZone={site.tenant.timezone} />

      <div className="mt-10 flex justify-center sm:justify-start">
        <button type="button" className="acx-btn acx-btn-out" onClick={async () => { await api.logout(); await navigate('/'); }}>⎋ Sign out</button>
      </div>
    </AccountShell>
  );
}

const QUICK = [
  ['/account/bookings', '📅', 'My bookings', 'Check-in code, extend, cancel'],
  ['/account/wallet', '👛', 'Wallet', 'Balance and top-ups'],
  ['/account/loyalty', '⭐', 'Points', 'Earned and used points'],
  ['/account/offers', '🎁', 'Offers', 'Coupons for you'],
  ['/account/membership', '👑', 'Membership', 'Plans and hours left'],
  ['/account/tournaments', '🏆', 'Tournaments', 'Your entries'],
  ['/account/refer', '🤝', 'Refer a friend', 'Share and earn'],
  ['/account/invoices', '🧾', 'Invoices', 'Download bills'],
] as const;

function Stat({ icon, label, value, href, small, hint }: { icon: string; label: string; value: string; href?: string; small?: boolean; hint?: string }) {
  const inner = (
    <>
      <span className="acx-stat-ic" aria-hidden>{icon}</span>
      <dt className="acx-stat-l">{label}</dt>
      <dd className={`acx-stat-v ${small ? 'acx-stat-v-sm' : ''}`}>{value}</dd>
      {hint && <dd className="acx-stat-h">{hint}</dd>}
    </>
  );
  return href ? <a href={href} className="acx-stat acx-stat-link">{inner}</a> : <div className="acx-stat">{inner}</div>;
}

function NextBooking({ b, tz }: { b: Dashboard['upcoming']; tz: string }) {
  const left = useCountdown(b && (b.status === 'HELD' || b.status === 'PENDING_PAYMENT') ? b.holdExpiresAt : null);
  if (!b) {
    return (
      <section className="acx-next acx-next-empty">
        <span className="text-4xl" aria-hidden>🕹️</span>
        <div className="min-w-0 flex-1">
          <h2 className="acx-h2">No upcoming bookings</h2>
          <p className="acx-help">Pick a station and a time. It takes less than a minute.</p>
        </div>
        <a href="/book" className="acx-btn acx-btn-gold">Book now</a>
      </section>
    );
  }
  const holding = b.status === 'HELD' || b.status === 'PENDING_PAYMENT';
  const day = fmtDate(b.startAt, tz, { weekday: 'short', day: 'numeric', month: 'short' });
  return (
    <section aria-labelledby="next-title" className="acx-next">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="next-title" className="acx-kicker">Your next game</h2>
        <span className={`acx-pill ${statusTone(b.status)}`}>{STATUS_LABEL[b.status]}</span>
      </div>
      <p className="acx-next-title">{b.station.name}</p>
      <div className="acx-chips">
        <span className="acx-chip">📅 {day}</span>
        <span className="acx-chip">⏰ {fmtTime(b.startAt, tz)} – {fmtTime(b.endAt, tz)}</span>
        <span className="acx-chip">📍 {b.branch.name}</span>
      </div>
      <p className="mt-2 text-xs text-muted">Booking no. {b.bookingNumber}</p>
      {holding && <p className="acx-warn">⚠️ Your slot is on hold. Pay{left !== null ? ` within ${mmss(left)}` : ' now'} to confirm it.</p>}
      <div className="acx-actions">
        {holding ? (
          <a href={`/checkout?booking=${b.id}`} className="acx-btn acx-btn-gold">💳 Pay now{left !== null ? ` (${mmss(left)})` : ''}</a>
        ) : (
          <a href={`/account/bookings/${b.id}`} className="acx-btn acx-btn-gold">🎟️ Show check-in code</a>
        )}
        <a href={`/account/bookings/${b.id}`} className="acx-btn acx-btn-out">View details</a>
      </div>
    </section>
  );
}

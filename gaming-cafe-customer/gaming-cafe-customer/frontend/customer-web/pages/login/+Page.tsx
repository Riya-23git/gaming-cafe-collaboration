import { useEffect, useState, type FormEvent } from 'react';
import { useData } from 'vike-react/useData';
import { navigate } from 'vike/client/router';
import type { CustomerProfile, OtpRequestResult, SessionTokens } from '@gcs/types';
import { indianMobile } from '@gcs/validation';
import { Alert, AmbientBackground, Button, Field, GlassPanel, Input, OtpInput } from '@gcs/ui';
import { api, ApiClientError } from '../../src/services/api.js';
import type { Data } from './+data.js';

type Step = { kind: 'phone'; channel: 'WHATSAPP' | 'EMAIL' } | { kind: 'code'; phone: string; otp: OtpRequestResult };

const ta = {
  welcome: 'மீண்டும் வருக',
  welcomeSub: 'உங்கள் கேம் அமர்வைத் தொடங்க உள்நுழையுங்கள்',
  newPlayer: 'புதிய பிளேயரா? முதல் உள்நுழைவிலேயே கணக்கு உருவாகும்.',
  later: 'பிறகு உள்நுழைக',
  or: 'அல்லது',
  title: 'உள்நுழைக',
  kicker: 'தொடர நாணயம் செருகு',
  phoneLabel: 'பிளேயர் ஐடி (மொபைல் எண்)',
  start: 'ஸ்டார்ட் அழுத்து',
  cheat: 'சீட் கோடு உள்ளிடு',
  cheatHint: '6 இலக்க குறியீடு அனுப்பப்பட்டது:',
  unlock: 'திற',
  levelUp: 'லெவல் அப்!',
  ready: 'பிளேயர் ஒன் தயார்',
  phone: 'மொபைல் எண்',
  hint: 'WhatsApp-இல் 6 இலக்க குறியீட்டை அனுப்புவோம்.',
  send: 'WhatsApp-இல் குறியீடு அனுப்பு',
  verify: 'சரிபார்',
};
const en = { welcome: 'Welcome back', welcomeSub: 'Sign in to start your game session', newPlayer: 'New player? Your account is created on first sign in.', later: 'Sign in later', or: 'or', title: 'Sign in', kicker: 'Insert coin to continue', phoneLabel: 'Enter player ID (mobile number)', start: 'Press start', cheat: 'Enter cheat code', cheatHint: '6-digit code sent to', unlock: 'Unlock', levelUp: 'Level up!', ready: 'Ready player one', phone: 'Mobile number', hint: "We'll send a 6-digit code on WhatsApp.", send: 'Send code on WhatsApp', verify: 'Verify' };

/** Mobile number box: digits only, at most 10. A pasted +91 or leading 0 is dropped. */
function tenDigits(v: string): string {
  const d = v.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2); // +91 98765 43210
  if (d.length === 11 && d.startsWith('0')) return d.slice(1); // 098765 43210
  return d.slice(0, 10);
}

/** A friend's referral code from a shared link (/login?ref=CODE); only applied to new accounts. */
function referralFromUrl(): string | null {
  const ref = new URLSearchParams(window.location.search).get('ref')?.toUpperCase() ?? '';
  return /^[A-Z0-9]{4,16}$/.test(ref) ? ref : null;
}

/** Where to go after signing in: a same-site path from ?next= (never another origin), else the account. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get('next') ?? '';
  return /^\/(?![/\\])[^\s]*$/.test(next) ? next : '/account';
}

export default function Page() {
  const { site, locale } = useData<Data>();
  const t = locale === 'ta' ? ta : en;
  const [refCode, setRefCode] = useState<string | null>(null);
  useEffect(() => setRefCode(referralFromUrl()), []);
  const [step, setStep] = useState<Step>({ kind: 'phone', channel: 'WHATSAPP' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [levelUp, setLevelUp] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);

  useEffect(() => {
    if (step.kind !== 'code' || step.otp.channel !== 'WHATSAPP') return;
    setFailed(false);
    const i = setInterval(async () => {
      try {
        const s = await api.get<{ status: string }>(`/api/v1/auth/otp/${step.otp.requestId}/status?phone=${encodeURIComponent(step.phone)}`);
        if (s.status !== 'QUEUED') clearInterval(i);
        if (s.status === 'FAILED') setFailed(true);
      } catch {
        clearInterval(i);
      }
    }, 2500);
    return () => clearInterval(i);
  }, [step]);

  async function send(channel: 'WHATSAPP' | 'EMAIL', e?: FormEvent) {
    e?.preventDefault();
    const parsed = indianMobile.safeParse(step.kind === 'code' ? step.phone : phone);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Invalid number');
    setBusy(true);
    setError(null);
    try {
      const otp = await api.post<OtpRequestResult>('/api/v1/auth/otp/request', { phone: parsed.data, channel });
      setCode('');
      setStep({ kind: 'code', phone: parsed.data, otp });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  async function verify(e?: FormEvent) {
    e?.preventDefault();
    if (step.kind !== 'code' || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const ref = referralFromUrl();
      const res = await api.post<SessionTokens & { profile: CustomerProfile }>('/api/v1/auth/otp/verify', { requestId: step.otp.requestId, phone: step.phone, code, ...(ref ? { referralCode: ref } : {}) });
      api.signedIn(res);
      // Arcade "level up" splash for a moment, then on to the account (shorter with reduced motion).
      setLevelUp(true);
      await new Promise((r) => setTimeout(r, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 300 : 1400));
      await navigate(safeNext());
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Something went wrong');
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (code.length === 6 && !busy) void verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  // Development only: codes are not sent on WhatsApp but kept in the API's dev outbox, so show the latest one
  // for this number here. Compiled out of production builds (import.meta.env.DEV is false there).
  const [devCode, setDevCode] = useState<string | null>(null);
  useEffect(() => {
    setDevCode(null);
    if (!import.meta.env.DEV || step.kind !== 'code') return;
    const sentAfter = Date.parse(step.otp.expiresAt) - 5 * 60_000 - 5_000;
    let stop = false;
    const look = async () => {
      try {
        const r = await fetch('/api/dev/outbox');
        const b = (await r.json()) as { data?: Array<{ to: string; text: string; at: string }> };
        const hit = b.data?.find((m) => m.to === step.phone && Date.parse(m.at) >= sentAfter);
        const c = hit?.text.match(/\b\d{6}\b/)?.[0];
        if (c && !stop) return setDevCode(c);
      } catch {
        /* dev outbox not available */
      }
      if (!stop) setTimeout(look, 1500);
    };
    void look();
    return () => {
      stop = true;
    };
  }, [step]);

  const resendIn = step.kind === 'code' ?Math.max(0, Math.ceil((Date.parse(step.otp.resendAvailableAt) - now) / 1000)) : 0;

  return (
    <main id="main" className="login-page relative grid min-h-dvh place-items-center overflow-hidden px-4 pb-10 pt-24 md:pt-28">
      <AmbientBackground />
      <div className="login-shell">
      {/* Left: full-height game art (decorative). */}
      <aside className="login-art" aria-hidden="true">
        <img src="/images/login-art.jpg" alt="" />
        <span className="login-art-tag">● {site.tenant.name}</span>
      </aside>
      <GlassPanel className="login-card relative w-full p-8 md:p-10">
        <div className="login-col">
        <a href="/" className="font-stat text-xs uppercase tracking-[0.3em] text-brand-2" aria-label={site.branding?.logoUrl ? `${site.tenant.name} home` : undefined}>
          {site.branding?.logoUrl ? <img src={site.branding.logoUrl} alt="" className="login-logo h-14 w-auto" /> : site.tenant.name}
        </a>
        {/* Arcade HUD: player tag, level and XP bar (part-filled after the number, full once the code is in). */}
        <div className="login-hud" aria-hidden="true">
          <span className="login-hud-p1">Player 1</span>
          <span className="login-hud-lv">LV {step.kind === 'phone' ? 1 : 2}/2</span>
          <span className="login-hud-xp"><i style={{ width: levelUp ? '100%' : step.kind === 'phone' ? '35%' : `${60 + Math.round((code.length / 6) * 35)}%` }} /></span>
        </div>
        <h1 className="login-title">{t.welcome}</h1>
        <p className="login-sub">{t.welcomeSub}</p>
        <p className="login-kicker">{step.kind === 'phone' ? <>{t.kicker} <span className="login-blink">▸</span></> : t.cheat}</p>
        {refCode && step.kind === 'phone' && <Alert tone="info" className="mt-5">Joining with a friend’s code ({refCode}). You both earn points after your first paid session.</Alert>}
        {error && <Alert className="mt-5">{error}</Alert>}
        {step.kind === 'phone' ? (
          <form onSubmit={(e) => void send('WHATSAPP', e)} className="mt-6 space-y-5" noValidate>
            <Field label={t.phoneLabel} hint={t.hint}>
              {(ids) => <Input {...ids} type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="9876543210" value={phone} onChange={(e) => {
                // Digits only, max 10. Clean the box itself too: when only a letter is typed the state stays the same and React would not redraw it.
                const v = tenDigits(e.target.value);
                e.target.value = v;
                setPhone(v);
              }} />}
            </Field>
            <Button type="submit" size="lg" className="login-start w-full" disabled={busy} aria-label={t.send}>{busy ? 'Loading…' : <>▶ {t.start}</>}</Button>
          </form>
        ) : (
          <form onSubmit={verify} className="mt-6 space-y-5">
            <p className="text-sm text-muted">{t.cheatHint} <strong className="text-ink">{step.otp.destinationHint}</strong></p>
            {devCode && (
              <p className="login-devcode" role="note">
                DEV MODE · your code is <strong>{devCode}</strong>{' '}
                <button type="button" onClick={() => setCode(devCode)}>Fill it</button>
              </p>
            )}
            <div className="login-otp"><OtpInput value={code} onChange={setCode} disabled={busy} autoFocus /></div>
            {failed && (
              <Alert tone="warning">
                WhatsApp could not deliver the code.{' '}
                <button type="button" className="underline" onClick={() => void send('EMAIL')}>Send it to my verified email instead</button>
              </Alert>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={busy || code.length !== 6} aria-label={t.verify}>{busy ? 'Loading…' : <>▶ {t.unlock}</>}</Button>
            <div className="flex justify-between text-sm">
              <button type="button" className="text-muted hover:text-ink" onClick={() => setStep({ kind: 'phone', channel: 'WHATSAPP' })}>Change number</button>
              <button type="button" className="text-brand-2 disabled:text-muted" disabled={resendIn > 0 || busy} onClick={() => void send(step.otp.channel === 'EMAIL' ? 'EMAIL' : 'WHATSAPP')}>
                {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
              </button>
            </div>
            {step.otp.channel === 'WHATSAPP' && !failed && (
              <button type="button" className="text-xs text-muted underline" onClick={() => void send('EMAIL')}>Didn’t get it? Use my verified email</button>
            )}
          </form>
        )}
        </div>
        <p className="login-foot">{t.newPlayer} <span>{t.or}</span> <a href="/">{t.later}</a></p>
        {levelUp && (
          <div className="login-levelup" role="status">
            <p className="login-levelup-stars" aria-hidden="true">★ ★ ★</p>
            <p className="login-levelup-title">{t.levelUp}</p>
            <p className="login-levelup-sub">{t.ready}</p>
          </div>
        )}
      </GlassPanel>
      </div>
    </main>
  );
}

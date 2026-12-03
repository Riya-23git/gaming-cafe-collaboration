import { useEffect, useState, type FormEvent } from 'react';
import { useData } from 'vike-react/useData';
import { navigate } from 'vike/client/router';
import type { CustomerProfile, SessionTokens } from '@gcs/types';
import { indianMobile } from '@gcs/validation';
import { Alert, AmbientBackground, Button, Field, GlassPanel, Input } from '@gcs/ui';
import { api, ApiClientError } from '../../src/services/api.js';
import type { Data } from './+data.js';

const ta = {
  welcome: 'மீண்டும் வருக',
  welcomeSub: 'உங்கள் கேம் அமர்வைத் தொடங்க உள்நுழையுங்கள்',
  newPlayer: 'புதிய பிளேயரா? முதல் உள்நுழைவிலேயே கணக்கு உருவாகும்.',
  later: 'பிறகு உள்நுழைக',
  or: 'அல்லது',
  title: 'உள்நுழைக',
  kicker: 'தொடர நாணயம் செருகு',
  phoneLabel: 'பிளேயர் ஐடி (மொபைல் எண்)',
  nameLabel: 'உங்கள் பெயர்',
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
const en = { welcome: 'Welcome back', welcomeSub: 'Sign in to start your game session', newPlayer: 'New player? Your account is created on first sign in.', later: 'Sign in later', or: 'or', title: 'Sign in', kicker: 'Insert coin to continue', phoneLabel: 'Enter player ID (mobile number)', nameLabel: 'Your name', start: 'Press start', cheat: 'Enter cheat code', cheatHint: '6-digit code sent to', unlock: 'Unlock', levelUp: 'Level up!', ready: 'Ready player one', phone: 'Mobile number', hint: "We'll send a 6-digit code on WhatsApp.", send: 'Send code on WhatsApp', verify: 'Verify' };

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
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [levelUp, setLevelUp] = useState(false);

  /** Name + mobile number sign in (no OTP): new numbers get an account with that name. */
  async function login(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) return setError('Enter your name');
    const parsed = indianMobile.safeParse(phone);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Invalid number');
    setBusy(true);
    setError(null);
    try {
      const ref = referralFromUrl();
      const res = await api.post<SessionTokens & { profile: CustomerProfile }>('/api/v1/auth/login', { name: name.trim(), phone: parsed.data, ...(ref ? { referralCode: ref } : {}) });
      api.signedIn(res);
      // Arcade "level up" splash for a moment, then on (shorter with reduced motion).
      setLevelUp(true);
      await new Promise((r) => setTimeout(r, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 300 : 1400));
      await navigate(safeNext());
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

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
        {/* Arcade HUD: player tag, level and XP bar (fills as the name and number are typed). */}
        <div className="login-hud" aria-hidden="true">
          <span className="login-hud-p1">Player 1</span>
          <span className="login-hud-lv">LV 1</span>
          <span className="login-hud-xp"><i style={{ width: levelUp ? '100%' : `${20 + (name.trim().length >= 2 ? 30 : 0) + Math.round((phone.length / 10) * 45)}%` }} /></span>
        </div>
        <h1 className="login-title">{t.welcome}</h1>
        <p className="login-sub">{t.welcomeSub}</p>
        <p className="login-kicker">{t.kicker} <span className="login-blink">▸</span></p>
        {refCode && <Alert tone="info" className="mt-5">Joining with a friend’s code ({refCode}). You both earn points after your first paid session.</Alert>}
        {error && <Alert className="mt-5">{error}</Alert>}
        <form onSubmit={(e) => void login(e)} className="mt-6 space-y-5" noValidate>
          <Field label={t.nameLabel}>
            {(ids) => <Input {...ids} type="text" autoComplete="name" placeholder="Arun" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label={t.phoneLabel}>
            {(ids) => <Input {...ids} type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="9876543210" value={phone} onChange={(e) => {
              // Digits only, max 10. Clean the box itself too: when only a letter is typed the state stays the same and React would not redraw it.
              const v = tenDigits(e.target.value);
              e.target.value = v;
              setPhone(v);
            }} />}
          </Field>
          <Button type="submit" size="lg" className="login-start w-full" disabled={busy}>{busy ? 'Loading…' : <>▶ {t.start}</>}</Button>
        </form>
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

import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { CircleAlert, Eye, EyeOff, LockKeyhole, UserRound, X } from 'lucide-react';
import type { MfaChallenge, SessionTokens, StaffProfile } from '@gcs/types';
import { AmbientBackground, Button, Field, GlassPanel, Input, OtpInput } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { CafeLogo } from '../components/cafe-logo.js';

type SignedIn = { mfa: 'none' } & SessionTokens & { profile: StaffProfile };
type LoginResult = SignedIn | MfaChallenge;
type Step = { kind: 'password' } | { kind: 'mfa'; mfaToken: string };

const message = (err: unknown) => (err instanceof ApiClientError ? err.message : 'Something went wrong. Please try again.');

/** Admin sign-in: username + password, then the authenticator code when two-factor is on. */
export function LoginPage() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function done(res: SignedIn) {
    api.signedIn(res);
    navigate('/', { replace: true });
  }

  async function signIn(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) return setError('Enter your username and password.');
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<LoginResult>('/api/v1/admin/auth/password/login', { username: username.trim(), password });
      if (res.mfa === 'none') return done(res);
      setPassword('');
      setCode('');
      setStep({ kind: 'mfa', mfaToken: res.mfaToken });
    } catch (err) {
      setError(message(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  async function verifyMfa(e?: FormEvent) {
    e?.preventDefault();
    if (step.kind !== 'mfa' || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      done(await api.post<SignedIn>('/api/v1/admin/auth/mfa', { mfaToken: step.mfaToken, code }));
    } catch (err) {
      setError(message(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (step.kind === 'mfa' && code.length === 6 && !busy) void verifyMfa();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  if (state.status === 'signedIn') return <Navigate to="/" replace />;

  return (
    <main className="adm-login relative grid min-h-dvh place-items-center overflow-hidden bg-bg px-4 py-8 text-ink">
      <AmbientBackground />
      {/* Same black & gold split card as the customer sign-in: game art left, form right. */}
      <div className="adm-login-shell">
      <aside className="adm-login-art" aria-hidden="true">
        <span className="adm-login-art-fill" style={{ backgroundImage: `url(${import.meta.env.BASE_URL}images/login-hero-clean.png)` }} />
        <img src={`${import.meta.env.BASE_URL}images/login-hero-clean.png`} alt="" />
        <span className="adm-login-tag">● GOG admin</span>
      </aside>
      <GlassPanel className="adm-login-card relative w-full p-8">
        <CafeLogo name="Cafe logo" className="adm-login-logo mx-auto mb-5 h-24 w-auto max-w-[16rem] object-contain" />
        <p className="adm-login-kicker">Sign in admin page</p>
        <h1 className="adm-login-title">{step.kind === 'mfa' ? 'Two-factor verification' : 'Welcome back'}</h1>
        {step.kind === 'mfa' && <p className="adm-login-sub">One more step to unlock the dashboard</p>}

        <div className="adm-login-error-slot" aria-live="polite">
          {error && (
            <div key={error} role="alert" className="adm-login-error">
              <CircleAlert className="adm-login-error-icon" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="adm-login-error-text">{error}</p>
              </div>
              <button type="button" className="adm-login-error-close" aria-label="Dismiss message" onClick={() => setError(null)}><X className="h-4 w-4" aria-hidden /></button>
            </div>
          )}
        </div>



        {step.kind === 'password' && (
          <form onSubmit={signIn} className="mt-2 space-y-4" noValidate>
            <Field label="Username">
              {(ids) => (
                <div className="relative">
                  <UserRound className="adm-login-ico" aria-hidden />
                  <Input {...ids} name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Enter your username" value={username} onChange={(e) => setUsername(e.target.value)} className="pl-11" autoFocus />
                </div>
              )}
            </Field>
            <Field label="Password">
              {(ids) => (
                <div className="relative">
                  <LockKeyhole className="adm-login-ico" aria-hidden />
                  <Input {...ids} name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(e) => setPassword(e.target.value)} className="pl-11 pr-12" />
                  <button type="button" className="adm-login-eye" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} title={showPassword ? 'Hide password' : 'Show password'}>
                    {showPassword ? <Eye className="h-5 w-5" aria-hidden /> : <EyeOff className="h-5 w-5" aria-hidden />}
                  </button>
                </div>
              )}
            </Field>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            <p className="adm-login-forgot">Forgot your password? Ask the cafe owner to reset it.</p>
          </form>
        )}

        {step.kind === 'mfa' && (
          <form onSubmit={verifyMfa} className="mt-2 space-y-5">
            <p className="text-sm text-muted">Enter the 6-digit code from your authenticator app.</p>
            <OtpInput value={code} onChange={setCode} disabled={busy} autoFocus label="Authenticator code" />
            <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
              {busy ? 'Verifying…' : 'Verify'}
            </Button>
            <button type="button" className="w-full text-sm text-muted hover:text-ink" onClick={() => { setStep({ kind: 'password' }); setError(null); }}>
              Back
            </button>
          </form>
        )}
      </GlassPanel>
      </div>
    </main>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import type { MfaChallenge, OtpRequestResult, SessionTokens, StaffProfile } from '@gcs/types';
import { indianMobile } from '@gcs/validation';
import { AmbientBackground, Alert, Button, Field, GlassPanel, Input, OtpInput } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { CafeLogo } from '../components/cafe-logo.js';

type VerifyResult = ({ mfa: 'none' } & SessionTokens & { profile: StaffProfile }) | MfaChallenge;
type Step = { kind: 'phone' } | { kind: 'code'; phone: string; otp: OtpRequestResult } | { kind: 'mfa'; mfaToken: string };

const message = (err: unknown) => (err instanceof ApiClientError ? err.message : 'Something went wrong. Please try again.');

export function LoginPage() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ kind: 'phone' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [delivery, setDelivery] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Poll delivery status so staff learn quickly if WhatsApp could not deliver.
  useEffect(() => {
    if (step.kind !== 'code') return;
    setDelivery(null);
    const t = setInterval(async () => {
      try {
        const s = await api.get<{ status: string }>(`/api/v1/admin/auth/otp/${step.otp.requestId}/status?phone=${encodeURIComponent(step.phone)}`);
        setDelivery(s.status);
        if (s.status !== 'QUEUED') clearInterval(t);
      } catch {
        clearInterval(t);
      }
    }, 2500);
    return () => clearInterval(t);
  }, [step]);

  async function requestCode(e?: FormEvent) {
    e?.preventDefault();
    const parsed = indianMobile.safeParse(step.kind === 'code' ? step.phone : phone);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Invalid number');
    setBusy(true);
    setError(null);
    try {
      const otp = await api.post<OtpRequestResult>('/api/v1/admin/auth/otp/request', { phone: parsed.data });
      setCode('');
      setStep({ kind: 'code', phone: parsed.data, otp });
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e?: FormEvent) {
    e?.preventDefault();
    if (step.kind === 'phone' || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      if (step.kind === 'code') {
        const res = await api.post<VerifyResult>('/api/v1/admin/auth/otp/verify', { requestId: step.otp.requestId, phone: step.phone, code });
        if (res.mfa === 'none') {
          api.signedIn(res);
          navigate('/', { replace: true });
        } else {
          setCode('');
          setStep({ kind: 'mfa', mfaToken: res.mfaToken });
        }
      } else {
        const res = await api.post<{ mfa: 'none' } & SessionTokens & { profile: StaffProfile }>('/api/v1/admin/auth/mfa', { mfaToken: step.mfaToken, code });
        api.signedIn(res);
        navigate('/', { replace: true });
      }
    } catch (err) {
      setError(message(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (code.length === 6 && !busy) void verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  if (state.status === 'signedIn') return <Navigate to="/" replace />;

  const resendIn = step.kind === 'code' ? Math.max(0, Math.ceil((Date.parse(step.otp.resendAvailableAt) - now) / 1000)) : 0;

  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-bg px-4 text-ink">
      <AmbientBackground />
      <GlassPanel className="relative w-full max-w-md p-8">
        <CafeLogo name="Cafe logo" className="mb-5 h-16 w-auto max-w-[14rem] object-contain" />
        <p className="font-stat text-xs uppercase tracking-[0.3em] text-brand-2">Cafe Admin</p>
        <h1 className="mt-2 text-2xl font-bold">{step.kind === 'mfa' ? 'Two-factor verification' : 'Sign in'}</h1>

        {error && <Alert className="mt-5">{error}</Alert>}

        {step.kind === 'phone' && (
          <form onSubmit={requestCode} className="mt-6 space-y-5" noValidate>
            <Field label="Mobile number" hint="We'll send a 6-digit code on WhatsApp.">
              {(ids) => <Input {...ids} type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />}
            </Field>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? 'Sending…' : 'Send code on WhatsApp'}
            </Button>
          </form>
        )}

        {step.kind === 'code' && (
          <form onSubmit={verify} className="mt-6 space-y-5">
            <p className="text-sm text-muted">
              Enter the code sent to <strong className="text-ink">{step.otp.destinationHint}</strong>.
            </p>
            <OtpInput value={code} onChange={setCode} disabled={busy} autoFocus />
            {delivery === 'FAILED' && <Alert tone="warning">WhatsApp could not deliver the code. Check the number or ask the owner to verify the WhatsApp integration.</Alert>}
            <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
              {busy ? 'Verifying…' : 'Verify'}
            </Button>
            <div className="flex justify-between text-sm">
              <button type="button" className="text-muted hover:text-ink" onClick={() => setStep({ kind: 'phone' })}>
                Change number
              </button>
              <button type="button" className="text-brand-2 disabled:text-muted" disabled={resendIn > 0 || busy} onClick={() => void requestCode()}>
                {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
              </button>
            </div>
          </form>
        )}

        {step.kind === 'mfa' && (
          <form onSubmit={verify} className="mt-6 space-y-5">
            <p className="text-sm text-muted">Enter the 6-digit code from your authenticator app.</p>
            <OtpInput value={code} onChange={setCode} disabled={busy} autoFocus label="Authenticator code" />
            <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
              {busy ? 'Verifying…' : 'Verify'}
            </Button>
          </form>
        )}
      </GlassPanel>
    </main>
  );
}

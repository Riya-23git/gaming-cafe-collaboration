import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, OtpInput, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth, useProfile } from '../context/auth.js';

interface SessionRow {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

const errText = (e: unknown) => (e instanceof ApiClientError ? e.message : e ? 'Request failed' : null);

function TwoFactor() {
  const profile = useProfile();
  const { reloadProfile } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    // QR is generated locally — the secret never goes to a third-party service.
    if (setup) void QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 200 }).then(setQr);
  }, [setup]);
  const start = useMutation({ mutationFn: () => api.post<{ secret: string; otpauthUrl: string }>('/api/v1/admin/auth/totp/setup'), onSuccess: setSetup });
  const enable = useMutation({
    mutationFn: () => api.post('/api/v1/admin/auth/totp/enable', { code }),
    onSuccess: async () => {
      setSetup(null);
      setCode('');
      await reloadProfile();
    },
  });
  const disable = useMutation({
    mutationFn: () => api.post('/api/v1/admin/auth/totp/disable', { code }),
    onSuccess: async () => {
      setCode('');
      await reloadProfile();
    },
  });

  return (
    <Card className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Two-factor authentication</h2>
        <Badge tone={profile.totpEnabled ? 'success' : 'muted'}>{profile.totpEnabled ? 'On' : 'Off'}</Badge>
      </div>
      <p className="text-sm text-muted">Adds an authenticator-app code after the WhatsApp code. Strongly recommended for owners.</p>
      {errText(start.error ?? enable.error ?? disable.error) && <Alert>{errText(start.error ?? enable.error ?? disable.error)}</Alert>}
      {!profile.totpEnabled && !setup && <Button onClick={() => start.mutate()} disabled={start.isPending}>Set up authenticator</Button>}
      {setup && (
        <div className="space-y-4">
          <div className="flex flex-col items-start gap-4 sm:flex-row">
            {qr ? <img src={qr} alt="QR code for your authenticator app" className="rounded-xl bg-white p-2" width={200} height={200} /> : <Spinner />}
            <div className="text-sm">
              <p>Scan with Google Authenticator, Authy or 1Password, or enter this key:</p>
              <code className="mt-2 block break-all rounded-lg bg-bg-2 p-2 font-mono text-xs">{setup.secret}</code>
            </div>
          </div>
          <OtpInput value={code} onChange={setCode} label="Code from your app" />
          <Button onClick={() => enable.mutate()} disabled={code.length !== 6 || enable.isPending}>Turn on</Button>
        </div>
      )}
      {profile.totpEnabled && (
        <div className="space-y-3">
          <p className="text-sm">Enter a current code to turn two-factor off.</p>
          <OtpInput value={code} onChange={setCode} label="Authenticator code" />
          <Button variant="danger" onClick={() => disable.mutate()} disabled={code.length !== 6 || disable.isPending}>Turn off</Button>
        </div>
      )}
    </Card>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<SessionRow[]>('/api/v1/admin/auth/sessions') });
  const revoke = useMutation({ mutationFn: (id: string) => api.del(`/api/v1/admin/auth/sessions/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) });
  return (
    <Card className="p-6">
      <h2 className="font-semibold">Signed-in devices</h2>
      {q.isPending ? (
        <Spinner />
      ) : (
        <ul className="mt-4 divide-y divide-line">
          {q.data?.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-4 py-3 text-sm">
              <div>
                <p className="line-clamp-1">{s.userAgent ?? 'Unknown device'}</p>
                <p className="text-xs text-muted">
                  {s.ip ?? '—'} · last active {new Date(s.lastSeenAt).toLocaleString('en-IN')}
                </p>
              </div>
              {s.current ? <Badge tone="brand">This device</Badge> : <Button size="sm" variant="ghost" aria-label={`Sign out device ${s.userAgent ?? s.id}`} onClick={() => revoke.mutate(s.id)}>Sign out device</Button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Change your own admin password (needs the current one); other devices are signed out. */
function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const change = useMutation({
    mutationFn: () => api.post<{ changed: boolean; otherSessionsRevoked: number }>('/api/v1/admin/auth/password/change', { currentPassword: current, newPassword: next }),
    onSuccess: () => { setCurrent(''); setNext(''); setConfirm(''); },
  });
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold">Password</h2>
        <p className="text-sm text-muted">Use at least 8 characters. A short sentence is easy to remember and hard to guess.</p>
      </div>
      <form
        className="grid gap-4 sm:grid-cols-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setMismatch(next !== confirm);
          if (next === confirm && current && next) change.mutate();
        }}
        noValidate
      >
        <Field label="Current password">{(ids) => <Input {...ids} type="password" autoComplete="current-password" value={current} onChange={(ev) => setCurrent(ev.target.value)} />}</Field>
        <Field label="New password">{(ids) => <Input {...ids} type="password" autoComplete="new-password" value={next} onChange={(ev) => setNext(ev.target.value)} />}</Field>
        <Field label="Repeat new password" error={mismatch ? 'Passwords do not match' : undefined}>{(ids) => <Input {...ids} type="password" autoComplete="new-password" value={confirm} onChange={(ev) => setConfirm(ev.target.value)} />}</Field>
        <div className="sm:col-span-3 space-y-3">
          {change.error && <Alert>{change.error instanceof ApiClientError ? change.error.message : 'Could not change the password'}</Alert>}
          {change.isSuccess && <Alert tone="success">Password changed{change.data.otherSessionsRevoked ? `; signed out of ${change.data.otherSessionsRevoked} other device(s)` : ''}.</Alert>}
          <Button type="submit" disabled={change.isPending || !current || !next || !confirm}>{change.isPending ? 'Saving…' : 'Change password'}</Button>
        </div>
      </form>
    </Card>
  );
}

export function SecurityPage() {
  return (
    <section className="max-w-3xl space-y-6" aria-labelledby="sec-title">
      <h1 id="sec-title" className="text-2xl font-bold">Security</h1>
      <ChangePassword />
      <TwoFactor />
      <Sessions />
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { StaffProfile } from '@gcs/types';
import { Alert, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';

/**
 * Landing page for support access from the Super Admin: exchanges the one-time ticket (in the URL fragment, so it is
 * never sent to a server log) for a time-limited owner session, then opens the dashboard with the support banner.
 */
export function SupportAccessPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const ticket = window.location.hash.slice(1);
    window.history.replaceState(null, '', window.location.pathname);
    if (!ticket) {
      setError('This support link is incomplete.');
      return;
    }
    api
      .post<{ accessToken: string; accessTokenExpiresAt: string; profile: StaffProfile }>('/api/v1/admin/auth/impersonation/exchange', { ticket })
      .then((res) => {
        api.signedIn(res);
        navigate('/', { replace: true });
      })
      .catch((e: unknown) => setError(e instanceof ApiClientError ? e.message : 'Could not start support access'));
  }, [navigate]);
  return (
    <main className="grid min-h-dvh place-items-center bg-bg p-6 text-ink">
      {error ? <Alert className="max-w-md">{error}</Alert> : <Spinner className="h-6 w-6" label="Starting support access" />}
    </main>
  );
}

import { createApiClient, type SessionPayload } from '@gcs/shared';
import type { CustomerProfile } from '@gcs/types';

type Listener = (s: SessionPayload<CustomerProfile> | null) => void;
const listeners = new Set<Listener>();

/** Browser-side client for customer endpoints (same-origin /api on the cafe's host). */
export const api = createApiClient<CustomerProfile>({ authBase: '/api/v1/auth', onSession: (s) => listeners.forEach((l) => l(s)) });

export function onSessionChange(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export { ApiClientError } from '@gcs/shared';

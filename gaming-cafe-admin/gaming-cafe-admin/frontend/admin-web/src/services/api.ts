import { createApiClient, type SessionPayload } from '@gcs/shared';
import type { StaffProfile } from '@gcs/types';

type Listener = (s: SessionPayload<StaffProfile> | null) => void;
const listeners = new Set<Listener>();

/** Single API client for the Cafe Admin app (same-origin /api; tenant = current host). */
export const api = createApiClient<StaffProfile>({
  authBase: '/api/v1/admin/auth',
  onSession: (s) => listeners.forEach((l) => l(s)),
});

export function onSessionChange(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export { ApiClientError } from '@gcs/shared';

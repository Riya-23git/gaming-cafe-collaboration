import type { ApiMeta, ApiResponse } from '@gcs/types';

/**
 * Centralised browser API client used by all three web apps.
 *  - Access token lives in memory only (never localStorage).
 *  - On 401 it refreshes once via the HttpOnly cookie (single-flight across concurrent calls),
 *    retries a REFRESH_RACE (another tab rotated first), then replays the request.
 *  - Sends the double-submit CSRF header on cookie-authenticated calls.
 */
export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export interface SessionPayload<P> {
  accessToken: string;
  accessTokenExpiresAt: string;
  profile: P;
}

export interface ApiClientOptions<P> {
  /** e.g. '/api/v1/admin/auth' — refresh and logout live here. */
  authBase: string;
  baseUrl?: string;
  onSession?: (session: SessionPayload<P> | null) => void;
  fetchImpl?: typeof fetch;
}

function readCookie(name: string): string | undefined {
  // Works in browsers; returns undefined on the server (no DOM types needed by Node consumers).
  const doc = (globalThis as { document?: { cookie: string } }).document;
  if (!doc) return undefined;
  return doc.cookie
    .split('; ')
    .find((c: string) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createApiClient<P>(opts: ApiClientOptions<P>) {
  const base = opts.baseUrl ?? '';
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  let accessToken: string | null = null;
  let refreshing: Promise<SessionPayload<P> | null> | null = null;

  async function parseEnvelope<T>(res: Response): Promise<{ data: T; meta: ApiMeta }> {
    const body = (await res.json().catch(() => null)) as ApiResponse<T> | null;
    if (!body) throw new ApiClientError(res.status, 'BAD_RESPONSE', 'Unexpected response from server');
    if (!body.ok) throw new ApiClientError(res.status, body.error.code, body.error.message, body.error.details);
    return { data: body.data, meta: body.meta ?? {} };
  }

  async function parse<T>(res: Response): Promise<T> {
    return (await parseEnvelope<T>(res)).data;
  }

  function setSession(session: SessionPayload<P> | null) {
    accessToken = session?.accessToken ?? null;
    opts.onSession?.(session);
  }

  async function refreshOnce(): Promise<SessionPayload<P> | null> {
    // In a browser, the readable CSRF cookie is set and expires together with the refresh cookie: without it there is
    // no session to restore, so skip a request that could only fail (and log a console error for signed-out visitors).
    if ((globalThis as { document?: unknown }).document && !readCookie('gcs_csrf')) {
      setSession(null);
      return null;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await doFetch(`${base}${opts.authBase}/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('gcs_csrf') ?? '', accept: 'application/json' },
      });
      try {
        const session = await parse<SessionPayload<P>>(res);
        setSession(session);
        return session;
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'REFRESH_RACE') {
          await sleep(250 * (attempt + 1));
          continue;
        }
        setSession(null);
        return null;
      }
    }
    setSession(null);
    return null;
  }

  /** Restore a session from the refresh cookie (call once on app start). */
  function refresh(): Promise<SessionPayload<P> | null> {
    refreshing ??= refreshOnce().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function request<T>(method: string, path: string, body?: unknown, retried = false, extra?: Record<string, string>): Promise<T> {
    return (await requestEnvelope<T>(method, path, body, retried, undefined, extra)).data;
  }

  async function requestEnvelope<T>(method: string, path: string, body?: unknown, retried = false, raw?: { body: Blob; contentType: string }, extra?: Record<string, string>): Promise<{ data: T; meta: ApiMeta }> {
    const headers: Record<string, string> = { accept: 'application/json', ...(extra ?? {}) };
    if (raw) headers['content-type'] = raw.contentType;
    else if (body !== undefined) headers['content-type'] = 'application/json';
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    const payload = raw ? { body: raw.body } : body !== undefined ? { body: JSON.stringify(body) } : {};
    const res = await doFetch(`${base}${path}`, { method, credentials: 'include', headers, ...payload });
    if (res.status === 401 && !retried && accessToken) {
      const session = await refresh();
      if (session) return requestEnvelope<T>(method, path, body, true, raw, extra);
    }
    return parseEnvelope<T>(res);
  }

  return {
    get: <T>(path: string) => request<T>('GET', path),
    /** GET returning the data together with pagination meta. */
    getPage: <T>(path: string) => requestEnvelope<T>('GET', path),
    /** `headers` carries e.g. Idempotency-Key for money-moving requests (kept across the token-refresh retry). */
    post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>('POST', path, body ?? {}, false, headers),
    put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
    patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
    del: <T>(path: string) => request<T>('DELETE', path),
    /** Upload a file as the raw request body (images). */
    upload: async <T>(path: string, file: Blob) => (await requestEnvelope<T>('POST', path, undefined, false, { body: file, contentType: file.type || 'application/octet-stream' })).data,
    refresh,
    /** Store a session returned by a login endpoint. */
    signedIn: (session: SessionPayload<P>) => setSession(session),
    async logout() {
      await doFetch(`${base}${opts.authBase}/logout`, { method: 'POST', credentials: 'include', headers: { 'x-csrf-token': readCookie('gcs_csrf') ?? '' } }).catch(() => undefined);
      setSession(null);
    },
    hasToken: () => accessToken !== null,
    /** Current access token (for the real-time socket handshake); refreshed transparently by `refresh()`. */
    getAccessToken: () => accessToken,
  };
}

export type ApiClient<P> = ReturnType<typeof createApiClient<P>>;

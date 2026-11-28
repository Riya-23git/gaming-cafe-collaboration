import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api-client.js';

type Call = { url: string; init: RequestInit };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('createApiClient', () => {
  it('in a browser without a session cookie, restoring the session makes no request', async () => {
    const g = globalThis as { document?: { cookie: string } };
    g.document = { cookie: 'gcs_lang=en' };
    try {
      let calls = 0;
      const api = createApiClient({ authBase: '/auth', fetchImpl: (async () => { calls++; return json(401, {}); }) as unknown as typeof fetch });
      expect(await api.refresh()).toBeNull();
      expect(calls).toBe(0);
      g.document.cookie = 'gcs_csrf=abc';
      await api.refresh().catch(() => null);
      expect(calls).toBeGreaterThan(0);
    } finally {
      delete g.document;
    }
  });

  it('refreshes once on 401 and replays the request with the new token', async () => {
    const calls: Call[] = [];
    let refreshes = 0;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/refresh')) {
        refreshes++;
        return json(200, { ok: true, data: { accessToken: 'new', accessTokenExpiresAt: '', profile: { id: 1 } } });
      }
      const auth = (init.headers as Record<string, string>).authorization;
      return auth === 'Bearer new' ? json(200, { ok: true, data: 'ok' }) : json(401, { ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } });
    }) as unknown as typeof fetch;
    const sessions: unknown[] = [];
    const api = createApiClient({ authBase: '/auth', fetchImpl, onSession: (s) => sessions.push(s) });
    api.signedIn({ accessToken: 'old', accessTokenExpiresAt: '', profile: { id: 1 } });
    const [a, b] = await Promise.all([api.get('/x'), api.get('/y')]);
    expect([a, b]).toEqual(['ok', 'ok']);
    expect(refreshes).toBe(1); // single-flight
    expect(sessions).toHaveLength(2);
  });

  it('retries a refresh race and surfaces API errors with codes', async () => {
    let n = 0;
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/refresh')) {
        n++;
        return n === 1 ? json(409, { ok: false, error: { code: 'REFRESH_RACE', message: 'retry' } }) : json(200, { ok: true, data: { accessToken: 't', accessTokenExpiresAt: '', profile: {} } });
      }
      return json(403, { ok: false, error: { code: 'FORBIDDEN', message: 'nope', details: { missing: ['x'] } } });
    }) as unknown as typeof fetch;
    const api = createApiClient({ authBase: '/auth', fetchImpl });
    expect(await api.refresh()).toMatchObject({ accessToken: 't' });
    expect(n).toBe(2);
    await expect(api.get('/z')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', details: { missing: ['x'] } });
  });

  it('clears the session when refresh fails', async () => {
    const fetchImpl = (async () => json(401, { ok: false, error: { code: 'UNAUTHENTICATED', message: 'x' } })) as unknown as typeof fetch;
    const sessions: unknown[] = [];
    const api = createApiClient({ authBase: '/auth', fetchImpl, onSession: (s) => sessions.push(s) });
    expect(await api.refresh()).toBeNull();
    expect(sessions).toEqual([null]);
    expect(api.hasToken()).toBe(false);
  });
});

import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { visitorIp } from './api.js';

/**
 * Forwards every /api/* request (logo + station photos at /api/files/…, the booking timeline, sign-in, checkout)
 * to the API, the same way `vike dev` does through vite.config.ts. In production nginx normally does this before a
 * request ever reaches us; when it doesn't (no nginx, or a host that only runs this server) the browser's /api calls
 * would otherwise fall through to page rendering and 404, so the logo and images would vanish only after deploy.
 *
 * The Host header is kept so the API resolves the right cafe. Bodies and responses are streamed, not buffered.
 */
const API_BASE = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

/** Hop-by-hop headers that must not be forwarded (RFC 9110 §7.6.1). */
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade']);

export function apiProxy(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const url = req.url ?? '';
  if (url !== '/api' && !url.startsWith('/api/')) return next();

  const target = new URL(url, API_BASE);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;

  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !HOP.has(k)) headers[k] = v;
  const ip = visitorIp(req.headers) ?? req.socket.remoteAddress?.replace(/^::ffff:/, '');
  if (ip) headers['x-forwarded-for'] = ip;
  if (!headers['x-forwarded-proto']) headers['x-forwarded-proto'] = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';

  const upstream = send(target, { method: req.method, headers }, (r) => {
    res.statusCode = r.statusCode ?? 502;
    for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !HOP.has(k)) res.setHeader(k, v);
    r.pipe(res);
  });
  upstream.setTimeout(30_000, () => upstream.destroy(new Error('API timeout')));
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: { code: 'API_UNAVAILABLE', message: 'The booking service is not reachable right now.' } }));
    } else res.end();
  });
  req.pipe(upstream);
}

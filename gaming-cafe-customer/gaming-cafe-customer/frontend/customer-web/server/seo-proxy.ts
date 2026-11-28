import { visitorIp } from './api.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * Root-level SEO/PWA files are generated per tenant by the API. The customer-web server forwards them
 * with the visitor's Host and public origin so URLs inside (sitemap locs, robots Sitemap:) are correct.
 */
const FILES: Record<string, string> = {
  '/sitemap.xml': 'sitemap.xml',
  '/robots.txt': 'robots.txt',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/icon-192.png': 'icon-192.png',
  '/icon-512.png': 'icon-512.png',
  '/og-image.png': 'og-image.png',
};

export function seoProxy(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const path = (req.url ?? '').split('?')[0]!;
  const file = FILES[path];
  if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
  const host = req.headers.host ?? '';
  const isLocal = /^(localhost|127\.|[\w-]+\.localhost)(:\d+)?$/.test(host);
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() || (isLocal ? 'http' : 'https');
  const url = new URL(`/api/v1/public/seo/${file}?origin=${encodeURIComponent(`${proto}://${host}`)}`, process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000');
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const ip = visitorIp(req.headers);
  const upstream = send(url, { method: req.method, headers: { host, accept: '*/*', ...(ip ? { 'x-forwarded-for': ip } : {}) }, timeout: 5000 }, (r) => {
    res.statusCode = r.statusCode ?? 502;
    for (const h of ['content-type', 'cache-control', 'etag', 'content-length']) if (r.headers[h]) res.setHeader(h, r.headers[h]!);
    r.pipe(res);
  });
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', () => {
    if (!res.headersSent) res.statusCode = 502;
    res.end();
  });
  upstream.end();
}

/**
 * Production SSR server for the customer website. nginx proxies tenant hosts here (and /api to the
 * API). Static assets are immutable and served with long cache headers.
 */
import express from 'express';
import sirv from 'sirv';
import { renderPage } from 'vike/server';
import { seoProxy } from './seo-proxy.js';

const port = Number(process.env.PORT ?? 3000);
const root = new URL('../dist/client', import.meta.url).pathname;

/**
 * Content-Security-Policy for every response. The SSR output has no inline executable scripts (Vike's page data and
 * JSON-LD are non-executable JSON), so scripts are limited to our own bundles and Razorpay Checkout. Style attributes
 * need 'unsafe-inline'. Images and the hero video may come from the cafe's CDN, hence https: for media.
 * frame-ancestors 'none' stops clickjacking of login, checkout and account pages.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://checkout.razorpay.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.razorpay.com",
  'frame-src https://api.razorpay.com https://checkout.razorpay.com https://www.google.com https://maps.google.com',
  "worker-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  ...(process.env.NODE_ENV === 'production' ? ['upgrade-insecure-requests'] : []),
].join('; ');

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});
app.use(seoProxy);
// The service worker must never be cached long-term, or clients would keep an outdated one.
app.get('/sw.js', (_req, res) => {
  res.sendFile('sw.js', { root, headers: { 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/', 'Content-Type': 'text/javascript; charset=utf-8' } });
});
app.use(sirv(root, { immutable: true, maxAge: 31_536_000, gzip: true, brotli: true }));

app.get('/healthz', (_req, res) => {
  res.json({ ok: true });
});

app.use(async (req, res, next) => {
  try {
    const pageContext = await renderPage({ urlOriginal: req.originalUrl, headersOriginal: req.headers });
    const { httpResponse } = pageContext;
    if (!httpResponse) return next();
    for (const [name, value] of httpResponse.headers) res.setHeader(name, value);
    res.status(httpResponse.statusCode);
    httpResponse.pipe(res);
  } catch (err) {
    next(err);
  }
});

app.listen(port, () => {
  console.log(JSON.stringify({ level: 'info', msg: 'customer-web listening', port }));
});

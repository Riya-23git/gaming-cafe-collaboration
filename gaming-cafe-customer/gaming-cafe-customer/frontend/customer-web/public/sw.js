/*
 * Customer website service worker.
 *  - Static build assets (/assets/*, fonts): cache-first (they are content-hashed and immutable).
 *  - Public pages and public content GETs: network-first, falling back to the last saved copy offline.
 *  - Booking, availability, live board, auth, account and every non-GET request: network only —
 *    never served from cache, so nobody books against stale availability.
 */
const VERSION = 'gcs-v1';
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;
const NETWORK_ONLY = [/^\/api\/v1\/(auth|me|admin|platform)/, /^\/api\/v1\/public\/(availability|live|enquiries)/, /^\/(book|account|login|checkout)(\/|$)/, /^\/api\/dev/];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

async function networkFirst(request) {
  const cache = await caches.open(PAGES);
  try {
    const res = await fetch(request);
    if (res.ok && res.type === 'basic') cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreVary: true });
    if (hit) return hit;
    if (request.mode === 'navigate') {
      const home = await cache.match('/', { ignoreVary: true });
      if (home) return home;
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NETWORK_ONLY.some((re) => re.test(url.pathname))) return;
  if (url.pathname.startsWith('/assets/') || /\.(woff2?|png|webp|svg|ico)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (request.mode === 'navigate' || url.pathname.startsWith('/api/v1/public/') || url.pathname.startsWith('/api/files/')) {
    event.respondWith(networkFirst(request));
  }
});

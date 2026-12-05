/**
 * DEMO MODE data (design preview without the backend).
 *
 * Used only when the site is started or built with `--mode demo` (`pnpm demo`, `pnpm build:demo`):
 *  - on the server, server/api.ts answers every /api/v1/public/* request from here instead of calling the API;
 *  - in the browser, installDemoFetch() answers the same requests, and politely refuses actions that need the real
 *    backend (sign-in, booking, payment) with a "preview" message.
 * Production builds never import this file's data path (the check is on import.meta.env.MODE).
 *
 * The content mirrors the demo cafe in backend/api/prisma/seed.ts and uses only pictures and clips that ship in
 * public/. No reviews, ratings or statistics are invented: those sections stay hidden, as on a new cafe.
 */

const BRANCH_ID = 'demo-branch-1';
const TZ = 'Asia/Kolkata';

const station = (id: string, name: string, code: string, consoleType: string, gen: string, screen: string | null, screenType: string, players: number, pads: number, price: string) => ({
  id, branchId: BRANCH_ID, name, code, consoleType, consoleGeneration: gen, screenSizeInches: screen, screenType,
  maxPlayers: players, controllerCount: pads, features: [], images: [], basePricePerHour: price, status: 'ACTIVE',
});

const STATIONS = [
  station('st-gta', 'GTA 6 Bay', 'PS5-01', 'PS5', 'PlayStation 5', '55.0', '4K HDR', 4, 2, '150.00'),
  station('st-gow', 'God of War Lounge', 'PS5P-01', 'PS5_PRO', 'PlayStation 5 Pro', '65.0', '4K OLED 120Hz', 4, 4, '220.00'),
  station('st-fc', 'FC 25 Arena', 'PS5-02', 'PS5', 'PlayStation 5', '55.0', '4K HDR', 4, 2, '150.00'),
  station('st-spidey', 'Spider-Man Suite', 'PS5-03', 'PS5', 'PlayStation 5', '55.0', '4K HDR', 2, 2, '150.00'),
  station('st-wwe', 'WWE 2K Ring Bay', 'PS4-01', 'PS4', 'PlayStation 4 Pro', '43.0', 'Full HD', 2, 2, '100.00'),
  station('st-pc1', 'Pro PC 1', 'PC-01', 'PC', 'High-end gaming PC', '27.0', '1440p 240Hz', 1, 0, '120.00'),
  station('st-vr', 'VR Arena', 'VR-01', 'VR', 'PlayStation VR2', null, 'OLED HMD', 1, 2, '250.00'),
  station('st-sim', 'Racing Rig', 'SIM-01', 'RACING_SIM', 'Direct-drive wheel rig', '49.0', 'Curved ultrawide', 1, 1, '200.00'),
];

const game = (id: string, title: string, genre: string, consoles: string[], min: number, max: number, featured: boolean, cover: string | null = null) => ({
  id, title, slug: id, genre, supportedConsoles: consoles, coverImageUrl: cover, description: null,
  minPlayers: min, maxPlayers: max, isMultiplayer: max > 1, isFeatured: featured,
});

const GAMES = [
  game('gta-5', 'GTA 5', 'ACTION', ['PS5', 'PS4', 'PC'], 1, 1, true),
  game('god-of-war-ragnarok', 'God of War Ragnarök', 'ACTION', ['PS5', 'PS5_PRO'], 1, 1, true),
  game('ea-sports-fc-25', 'EA SPORTS FC 25', 'SPORTS', ['PS5', 'PS4', 'PC'], 1, 4, true),
  game('spider-man-2', "Marvel's Spider-Man 2", 'ACTION', ['PS5'], 1, 1, true),
  game('wwe-2k24', 'WWE 2K24', 'FIGHTING', ['PS5', 'PS4'], 1, 4, true),
  game('gran-turismo-7', 'Gran Turismo 7', 'RACING', ['PS5', 'PS4', 'RACING_SIM'], 1, 2, false),
  game('tekken-8', 'Tekken 8', 'FIGHTING', ['PS5', 'PC'], 1, 2, false),
  game('valorant', 'Valorant', 'SHOOTING', ['PC'], 1, 1, false),
];

const BRANCH = {
  id: BRANCH_ID, name: 'Chennai — Main Branch', slug: 'chennai-main',
  addressLine1: 'Your cafe address (set in Cafe Admin)', addressLine2: null, city: 'Chennai', state: 'Tamil Nadu', postalCode: '600001',
  latitude: null, longitude: null, phone: '+919000000001', whatsapp: '+919000000001', email: null, googleMapsUrl: null,
  openingHours: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '10:00', close: '23:00' }]])),
};

const BOOTSTRAP = {
  tenant: {
    id: 'demo-tenant', slug: 'demo-cafe', name: 'God of Gamers', status: 'ACTIVE', timezone: TZ, currency: 'INR',
    defaultLocale: 'en', supportedLocales: ['en'],
    booking: { slotIncrementMinutes: 15, minBookingMinutes: 60, maxBookingMinutes: 360, maxAdvanceDays: 14 },
  },
  branding: { primaryColor: '#f6c453', secondaryColor: '#c88a14', accentColor: '#ffe39a', logoUrl: null, faviconUrl: null, headingFont: 'Space Grotesk', bodyFont: 'Inter' },
  branches: [{ id: BRANCH.id, slug: BRANCH.slug, name: BRANCH.name, city: BRANCH.city, addressLine1: BRANCH.addressLine1, phone: BRANCH.phone, whatsapp: BRANCH.whatsapp }],
  content: {
    hero: {
      eyebrow: 'Chennai’s premium gaming lounge',
      headline: 'Enter the game. Experience the legend.',
      subheadline: 'Next-gen consoles, pro PCs, VR and racing rigs in a lounge built for legends.',
      primaryCta: { label: 'Book Your Gaming Session', href: '/book' },
      secondaryCta: { label: 'Explore Gaming Stations', href: '/stations' },
      media: { type: 'video', url: '/videos/hero-gaming-hd.mp4', posterUrl: '/videos/hero-gaming-hd-poster.jpg', alt: '' },
    },
    faq: {
      items: [
        { q: 'Do I need to book in advance?', a: 'Walk-ins are welcome, but booking online guarantees your station at the time you want.' },
        { q: 'Can I bring friends?', a: 'Yes. Most console bays seat up to four players; the price shown is per station.' },
        { q: 'How is time billed?', a: 'In 15-minute steps. You see the exact total before you confirm.' },
        { q: 'Do you serve food?', a: 'Yes — snacks, coffee and gamer combos can be ordered to your station.' },
      ],
    },
    contact: { phone: '+919000000001', whatsapp: '+919000000001' },
    seo: { title: 'God of Gamers — Gaming Cafe in Chennai', description: 'Book PS5, PC, VR and racing simulator sessions online.', ogImageUrl: null },
  },
  sections: { tournaments: false, events: false, gallery: false, blog: false, menu: true, memberships: false, reviews: false, games: true },
};

const PRICING = {
  consoles: [
    { consoleType: 'PS5', from: '120.00', to: '200.00', stations: 3, maxPlayers: 4 },
    { consoleType: 'PS5_PRO', from: '220.00', to: '220.00', stations: 1, maxPlayers: 4 },
    { consoleType: 'PC', from: '120.00', to: '120.00', stations: 1, maxPlayers: 1 },
    { consoleType: 'VR', from: '250.00', to: '250.00', stations: 1, maxPlayers: 1 },
  ],
  rules: [
    { id: 'r1', name: 'Weekday off-peak — PS5 (10:00–16:00)', consoleType: 'PS5', dayType: 'WEEKDAY', startMinute: 600, endMinute: 960, pricePerHour: '120.00', extraPlayerPerHour: null, minPlayers: null, maxPlayers: null },
    { id: 'r2', name: 'Weekend uplift — PS5', consoleType: 'PS5', dayType: 'WEEKEND', startMinute: 0, endMinute: 1440, pricePerHour: '180.00', extraPlayerPerHour: null, minPlayers: null, maxPlayers: null },
    { id: 'r3', name: 'Holiday — PS5', consoleType: 'PS5', dayType: 'HOLIDAY', startMinute: 0, endMinute: 1440, pricePerHour: '200.00', extraPlayerPerHour: null, minPlayers: null, maxPlayers: null },
  ],
  memberships: [],
};

const item = (id: string, name: string, price: string, isVeg: boolean, img: string) => ({ id, name, description: null, imageUrl: `/images/menu/${img}.jpg`, price, isVeg, isAvailable: true });
const MENU = [
  { id: 'c1', name: 'Snacks', slug: 'snacks', menuItems: [item('m1', 'Masala Fries', '120.00', true, 'masala-fries'), item('m2', 'Chicken Nuggets', '180.00', false, 'chicken-nuggets')] },
  { id: 'c2', name: 'Beverages', slug: 'beverages', menuItems: [item('m3', 'Filter Coffee', '60.00', true, 'filter-coffee'), item('m4', 'Cold Coffee', '110.00', true, 'cold-coffee')] },
  { id: 'c3', name: 'Soft Drinks', slug: 'soft-drinks', menuItems: [item('m5', 'Lime Soda', '70.00', true, 'lime-soda')] },
  { id: 'c4', name: 'Combos', slug: 'combos', menuItems: [item('m6', 'Gamer Combo (Fries + Cold Coffee)', '199.00', true, 'gamer-combo')] },
];

/** A fixed, believable "who is playing now" pattern (no randomness: same on server and browser). */
function live() {
  return {
    at: new Date().toISOString(),
    stations: STATIONS.map((s, i) => ({
      id: s.id, name: s.name, code: s.code, consoleType: s.consoleType, branchId: BRANCH_ID,
      state: i === 6 ? 'MAINTENANCE' : i % 3 === 1 ? 'IN_USE' : 'FREE',
      freeAt: i % 3 === 1 ? new Date(Date.now() + 45 * 60_000).toISOString() : null, nextBookingAt: null,
    })),
  };
}

function availability(q: URLSearchParams) {
  const startAt = q.get('startAt') ?? new Date().toISOString();
  const endAt = q.get('endAt') ?? new Date(Date.now() + 3600_000).toISOString();
  const hours = Math.max(0.25, (Date.parse(endAt) - Date.parse(startAt)) / 3600_000 || 1);
  const ct = q.get('consoleType');
  return {
    startAt, endAt, closed: false,
    available: STATIONS.filter((s) => !ct || s.consoleType === ct).map((s) => {
      const amount = (Number(s.basePricePerHour) * hours).toFixed(2);
      return {
        id: s.id, name: s.name, code: s.code, branchId: BRANCH_ID, branchName: BRANCH.name, consoleType: s.consoleType, maxPlayers: s.maxPlayers,
        images: [], screenSizeInches: s.screenSizeInches, screenType: s.screenType,
        quote: { subtotal: amount, segments: [{ minutes: Math.round(hours * 60), hourlyRate: s.basePricePerHour, ruleName: 'Standard rate', amount }] },
      };
    }),
  };
}

function schedule(q: URLSearchParams) {
  const date = q.get('date') ?? new Date().toISOString().slice(0, 10);
  const nowParts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const nowMin = Number(nowParts.find((p) => p.type === 'hour')?.value ?? 0) * 60 + Number(nowParts.find((p) => p.type === 'minute')?.value ?? 0);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const seed = [...date].reduce((a, c) => a + c.charCodeAt(0), 0);
  return {
    date, slotMinutes: 15, nowMinute: date === today ? nowMin : 0,
    stations: STATIONS.map((s, i) => {
      const busy: number[] = [];
      for (let h = 10; h < 23; h++) if ((h * 7 + i * 5 + seed) % 5 === 0) for (let m = 0; m < 60; m += 15) busy.push(h * 60 + m);
      return { id: s.id, name: s.name, code: s.code, consoleType: s.consoleType, branchId: BRANCH_ID, maxPlayers: s.maxPlayers, operational: s.consoleType !== 'VR' || i % 2 === 0, hours: [{ open: 600, close: 1380 }], busy, maintenance: [] };
    }),
  };
}

const POLICY = (title: string) => ({ title, body: `This ${title.toLowerCase()} will appear here once the cafe publishes it in Cafe Admin → Website content.` });

export const DEMO_MESSAGE = 'This is a design preview. Sign-in, booking and payments will work once the backend is connected.';
export const DEMO_STATION_IDS = STATIONS.map((s) => s.id);

type DemoResult = { status: number; body: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } } };
const ok = (data: unknown): DemoResult => ({ status: 200, body: { ok: true, data } });
const fail = (status: number, code: string, message: string): DemoResult => ({ status, body: { ok: false, error: { code, message } } });

/** Answer one API request the way the real backend would, from the demo data. */
export function demoResponse(pathWithQuery: string, method = 'GET'): DemoResult {
  const url = new URL(pathWithQuery, 'http://demo.local');
  const p = url.pathname.replace(/\/+$/, '');
  const q = url.searchParams;
  if (p.startsWith('/api/v1/auth')) return fail(401, 'UNAUTHENTICATED', DEMO_MESSAGE);
  if (p.startsWith('/api/v1/me')) return fail(method === 'GET' ? 401 : 503, method === 'GET' ? 'UNAUTHENTICATED' : 'DEMO_MODE', DEMO_MESSAGE);
  if (method !== 'GET') return fail(503, 'DEMO_MODE', DEMO_MESSAGE);
  const pub = p.replace(/^\/api\/v1\/public/, '');
  switch (pub) {
    case '/bootstrap': return ok(BOOTSTRAP);
    case '/stations': return ok(STATIONS);
    case '/games': return ok(q.get('featured') === 'true' ? GAMES.filter((g) => g.isFeatured) : GAMES);
    case '/live': return ok(live());
    case '/pricing': return ok(PRICING);
    case '/memberships': return ok([]);
    case '/reviews': return ok({ count: 0, average: null, items: [] });
    case '/tournaments': case '/events': case '/gallery': return ok([]);
    case '/blog': return ok({ items: [], categories: [] });
    case '/branches': return ok([BRANCH]);
    case '/menu': return ok(MENU);
    case '/availability': return ok(availability(q));
    case '/schedule': return ok(schedule(q));
  }
  const st = pub.match(/^\/stations\/([^/]+)$/);
  if (st) {
    const s = STATIONS.find((x) => x.id === st[1]);
    if (!s) return fail(404, 'NOT_FOUND', 'Station not found');
    const games = GAMES.filter((g) => g.supportedConsoles.includes(s.consoleType)).map((g) => ({ id: g.id, title: g.title, slug: g.slug, genre: g.genre, coverImageUrl: g.coverImageUrl }));
    return ok({ ...s, branch: { id: BRANCH.id, name: BRANCH.name, city: BRANCH.city }, games });
  }
  const pol = pub.match(/^\/(?:policies|content)\/([a-z-]+)$/);
  if (pol) return ok(POLICY(pol[1] === 'privacy' ? 'Privacy policy' : pol[1] === 'terms' ? 'Terms of service' : pol[1] === 'refund' ? 'Refund policy' : 'Policy'));
  return fail(404, 'NOT_FOUND', 'Not found');
}

/** Browser: answer /api calls from the demo data (installed once, before the app makes any request). */
export function installDemoFetch() {
  if (typeof window === 'undefined' || (window as { __gcsDemoFetch?: boolean }).__gcsDemoFetch) return;
  (window as { __gcsDemoFetch?: boolean }).__gcsDemoFetch = true;
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw, window.location.href);
    if (u.origin === window.location.origin && u.pathname.startsWith('/api/')) {
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const r = demoResponse(u.pathname + u.search, method);
      await new Promise((res) => setTimeout(res, 120)); // feel like a network call
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    }
    return real(input, init);
  };
}

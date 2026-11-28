/**
 * Generates docs/api-routes.md: every endpoint the API serves, read from the live Express router (so it cannot drift
 * from the code), grouped by area with that area's access rules. Descriptions live in docs/api.md.
 *   pnpm --filter @gcs/api docs:routes
 */
import { writeFileSync } from 'node:fs';
import { createApp } from '../src/http/app.js';
import { routeTable } from '../test/support/route-table.js';

const AREAS: Array<{ prefix: string; title: string; access: string }> = [
  { prefix: '/api/health', title: 'Health', access: 'Public. Liveness and readiness probes.' },
  { prefix: '/api/docs', title: 'API documentation', access: 'Public. OpenAPI document (core public endpoints).' },
  { prefix: '/api/v1/public', title: 'Public website API', access: 'Public, on a cafe host. The cafe is resolved from the Host header; rate-limited per IP.' },
  { prefix: '/api/v1/auth', title: 'Customer sign-in', access: 'Public, on a cafe host. WhatsApp OTP → access token + HttpOnly refresh cookie (CSRF double-submit on refresh/logout).' },
  { prefix: '/api/v1/me', title: 'Customer account', access: 'Customer access token (`Authorization: Bearer`), on the cafe host it was issued for.' },
  { prefix: '/api/v1/admin/auth', title: 'Cafe staff sign-in', access: 'Public, on a cafe host. Staff WhatsApp OTP (+ optional authenticator) → staff session.' },
  { prefix: '/api/v1/admin', title: 'Cafe Admin API', access: 'Staff access token; each route also checks a role permission (RBAC) and the plan feature it belongs to.' },
  { prefix: '/api/v1/onboarding', title: 'Cafe onboarding', access: 'Public self-serve sign-up of a new cafe, on the platform’s apex domain (rate-limited: 5 sign-ups per IP per hour).' },
  { prefix: '/api/v1/platform/auth', title: 'Platform admin sign-in', access: 'Platform host only. Email OTP + mandatory authenticator (TOTP).' },
  { prefix: '/api/v1/platform', title: 'Super Admin API', access: 'Platform admin token with completed MFA, on the platform host; each route checks a platform permission. Every change is audited.' },
  { prefix: '/api/v1/webhooks', title: 'Webhooks', access: 'Called by Razorpay / Meta. Verified by signature (HMAC) and de-duplicated by event id; no tokens.' },
  { prefix: '/api/files', title: 'Uploaded files', access: 'Public, immutable-cached (local storage driver only); paths are tenant-scoped.' },
  { prefix: '/api/internal', title: 'Internal', access: 'Private network only (blocked at nginx): metrics for Prometheus, TLS permission check for Caddy.' },
  { prefix: '/api/dev', title: 'Development only', access: 'Mounted only when NODE_ENV=development. Dev outbox showing sign-in codes instead of sending them.' },
];

const routes = routeTable(createApp());
const area = (p: string) => AREAS.find((a) => p === a.prefix || p.startsWith(`${a.prefix}/`)) ?? { prefix: '', title: 'Other', access: '' };
const groups = new Map<string, typeof routes>();
for (const r of routes) {
  const a = area(r.path).title;
  groups.set(a, [...(groups.get(a) ?? []), r]);
}

const order = ['get', 'post', 'put', 'patch', 'delete'];
let md = `# API endpoint reference\n\nGenerated from the live router by \`pnpm --filter @gcs/api docs:routes\` — **${routes.length} endpoints**.\n`;
md += 'What each endpoint does, request/response shapes and error codes are described in [api.md](api.md).\n\n';
md += 'All responses use the envelope `{ ok, data, meta? }` or `{ ok: false, error: { code, message, details?, requestId } }`.\n';
md += 'Path parameters are written `:name`.\n\n## Contents\n';
const titles = [...AREAS.map((a) => a.title), 'Other'].filter((t) => groups.has(t));
for (const t of titles) md += `- [${t}](#${t.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-')}) (${groups.get(t)!.length})\n`;
for (const t of titles) {
  const a = AREAS.find((x) => x.title === t);
  md += `\n## ${t}\n${a?.access ? `\n${a.access}\n` : ''}\n| Method | Path |\n| --- | --- |\n`;
  const list = [...groups.get(t)!].sort((x, y) => x.path.localeCompare(y.path) || order.indexOf(x.method) - order.indexOf(y.method));
  for (const r of list) md += `| ${r.method.toUpperCase()} | \`${r.path}\` |\n`;
}
writeFileSync(new URL('../../../docs/api-routes.md', import.meta.url), md);
console.log(`docs/api-routes.md: ${routes.length} endpoints in ${titles.length} areas`);
process.exit(0);

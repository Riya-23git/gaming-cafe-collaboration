# Gaming Cafe SaaS

A multi-tenant SaaS platform for gaming cafes in India. One installation serves any number of cafes, each with its own
branded website, admin panel, payment account and data, fully isolated from the others.

| Application | Who uses it | Where it runs |
| --- | --- | --- |
| **Customer website** | Gamers: browse stations, games, pricing, tournaments; book and pay online; account, wallet, membership, loyalty | `https://<cafe>.yourplatform.com` or the cafe's own domain |
| **Cafe Admin** | Cafe owners and staff: live floor, POS, bookings, sessions, food orders, inventory, staff, cash drawer, reports, website content, marketing | `https://<cafe>.yourplatform.com/admin/` |
| **Super Admin** | The platform operator: tenants, plans, subscriptions and billing, platform analytics, system status, audit logs, support access | `https://platform.yourplatform.com` |
| **Backend API + worker** | Serves all three apps; the worker sends WhatsApp/email messages and runs scheduled jobs | `/api` on every host |

Key properties:
- **Tenant isolation:** the tenant comes from the `Host` header only, and the database client is auto-scoped. Composite
  foreign keys back this up, and Redis keys, queues, sockets and file storage are all tenant-prefixed.
- **No double booking, by construction:** a unique 15-minute slot grid is enforced inside the database.
- **Payments settle to each cafe's own Razorpay account.** A payment is confirmed only by a verified signature or
  webhook, money is handled with `DECIMAL`/integer paise (never floats), and every total is re-audited daily.
- **Production tooling:** Docker Compose deployment, nginx with security headers, Prometheus alerts, backups with a
  verified restore drill, and an ops runbook.

---

## Technologies used

| Layer | Technology |
| --- | --- |
| Language / runtime | TypeScript 5.9 (strict), Node.js 22, pnpm 10 workspaces |
| Backend API | Express 5, Zod 4 (validation), jose (JWT), pino (logging), sharp (images), pdfkit / exceljs (invoices, exports) |
| Database | MariaDB 11 with Prisma 7 (MariaDB driver adapter) |
| Cache, queues, real-time | Redis 7 (ioredis), BullMQ, Socket.IO 4 |
| Customer website | React 19, Vike (server-side rendering), Tailwind CSS 4 |
| Admin apps | React 19, Vite 7, React Router 7, TanStack Query 5, Tailwind CSS 4 |
| Integrations | Razorpay (payments, refunds, subscriptions), WhatsApp Cloud API, Resend (email), S3 / Cloudflare R2 (optional storage) |
| Operations | Docker Compose, nginx, Caddy (custom-domain TLS), Prometheus + Alertmanager, Sentry (optional) |
| Testing | Vitest 4 (unit and integration on real MariaDB + Redis), Playwright + axe-core (browser, accessibility), autocannon (load) |

---

## Project folder structure

```
gaming-cafe-saas/
├── backend/
│   └── api/                       Backend API + background worker (package @gcs/api)
│       ├── prisma/
│       │   ├── schema.prisma      Data models (69 tables) — the "models" layer
│       │   ├── migrations/        SQL migrations (applied with prisma migrate deploy)
│       │   └── seed.ts            Demo cafe, plans, platform admin
│       ├── src/
│       │   ├── server.ts          HTTP server entry point
│       │   ├── worker.ts          Background worker entry point (queues, sweeps, daily audit)
│       │   ├── integrity-audit.ts CLI: money/ledger integrity audit
│       │   ├── config/            Environment variable schema (env.ts — every setting, validated)
│       │   ├── http/
│       │   │   ├── app.ts         Express app: route mounting (all API routes start here)
│       │   │   ├── middleware/    context, tenant resolution, rate limits, idempotency, error handler
│       │   │   ├── response.ts    Response envelope helpers
│       │   │   └── openapi.ts     OpenAPI document (core public endpoints)
│       │   ├── modules/           One folder per business feature:
│       │   │   │                    *routes.ts = route handlers (controllers), other files = services/logic
│       │   │   ├── auth/          Customer + staff sign-in (OTP, sessions, MFA), auth middleware
│       │   │   ├── booking/       Availability, booking engine, pricing quotes, hold expiry jobs
│       │   │   ├── payments/      Razorpay orders, webhooks, refunds, reconciliation
│       │   │   ├── ops/           Live floor, sessions, POS, food orders, cash drawer, invoices
│       │   │   ├── admin/         Cafe Admin resources (catalogue, inventory, staff, customers, content, uploads)
│       │   │   ├── growth/        Memberships, tournaments, referrals, waitlist, campaigns, analytics
│       │   │   ├── messaging/     WhatsApp / email delivery, templates, provider integrations
│       │   │   ├── public/        Public website API, sitemap/robots/manifest/share image
│       │   │   ├── platform/      Super Admin: tenants, plans, billing, domains, impersonation, analytics
│       │   │   ├── onboarding/    Self-serve cafe sign-up and provisioning
│       │   │   ├── audit/         Audit log + payment/ledger integrity audit
│       │   │   ├── system/        Monitoring metrics, system status, scheduler
│       │   │   ├── health/        Liveness / readiness
│       │   │   └── dev/           Development-only outbox (sign-in codes)
│       │   ├── tenancy/           Tenant context, scoped database clients, Redis/queue keys, plan limits
│       │   ├── realtime/          Socket.IO server and Redis pub/sub bus
│       │   └── lib/               Shared services: Prisma, Redis, crypto, JWT, cookies, storage, logger, Sentry
│       ├── scripts/               Build script, API route reference generator
│       └── test/                  unit/ and integration/ tests, test support (Razorpay mock, route table)
│
├── frontend/
│   ├── customer-web/              Customer website — SSR (package @gcs/customer-web)
│   │   ├── pages/                 Routes (Vike file-based: +Page.tsx view, +data.ts server data loading)
│   │   ├── server/                SSR server: security headers, API client, SEO file proxy
│   │   ├── src/
│   │   │   ├── components/        UI components (header, booking widget, cards, SEO meta…)
│   │   │   ├── services/          API client, Razorpay checkout, payment flow
│   │   │   ├── account/           Customer account shell and types
│   │   │   ├── tournaments/       Tournament registration panel
│   │   │   └── lib/               Formatting, i18n (English/Tamil), site data helpers
│   │   └── public/                Static files (service worker)
│   ├── admin-web/                 Cafe Admin SPA, served at /admin/ (package @gcs/admin-web)
│   │   └── src/
│   │       ├── pages/             One screen per file (floor, POS, bookings, reports, settings…)
│   │       ├── components/        Shared UI (data tables, POS kit, uploads, alerts, error screen)
│   │       ├── services/          API client, live updates (Socket.IO)
│   │       ├── context/           Auth/session provider
│   │       ├── router.tsx         Routes and navigation (permission-aware)
│   │       └── types.ts           Shared view types
│   └── super-admin-web/           Super Admin SPA (package @gcs/super-admin-web) — same layout as admin-web
│
├── packages/                      Shared code used by backend and frontend
│   ├── types/                     API envelope + domain enums (@gcs/types)
│   ├── validation/                Zod request schemas shared by API and forms (@gcs/validation)
│   ├── shared/                    Money (integer paise), slot grid, state machines, RBAC permissions (@gcs/shared)
│   ├── ui/                        Design system: theme tokens + React primitives (@gcs/ui)
│   └── config/                    Shared TypeScript configs
│
├── e2e/                           Playwright browser tests (desktop + phone) incl. SEO/accessibility audit
├── infrastructure/
│   ├── docker/                    Dockerfiles (Node apps, nginx with the admin SPAs)
│   ├── nginx/                     Production nginx templates + security-header snippets
│   ├── caddy/                     TLS edge for cafes' custom domains
│   ├── monitoring/                Prometheus, alert rules, Alertmanager
│   ├── scripts/                   Backup, restore, restore verification, restore drill
│   └── backups/                   Backup output folder (empty)
├── scripts/                       Load test
├── docs/                          Architecture, database, API, deployment, runbook, readiness, phase reports
├── docker-compose.yml             Full production stack
├── .env.example                   Production / Docker settings (copy to .env)
├── package.json                   Workspace scripts
└── pnpm-workspace.yaml / pnpm-lock.yaml
```

---

## Installation

### Prerequisites
- **Node.js 22+** and **pnpm 10** (`corepack enable` activates the pinned pnpm version)
- **MariaDB 11** and **Redis 7**, installed locally or run with Docker (see below)
- Docker 24+ with Compose v2, for production or for running MariaDB/Redis in containers

### 1. Install dependencies
```bash
corepack enable
pnpm install                      # installs every workspace (backend, frontends, packages, e2e)
```

### 2. Database configuration (MariaDB)
Create a database and a user. Pick your own password and use it in `DATABASE_URL` in the next step.
```sql
CREATE DATABASE gcs CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'gcs_user'@'%' IDENTIFIED BY 'choose-a-strong-password';
GRANT ALL PRIVILEGES ON gcs.* TO 'gcs_user'@'%';
-- only for running the integration tests / prisma migrate dev:
GRANT ALL PRIVILEGES ON gcs_test.* TO 'gcs_user'@'%';
GRANT ALL PRIVILEGES ON gcs_shadow.* TO 'gcs_user'@'%';
```
Or start MariaDB and Redis with Docker (it reads `MARIADB_*` and `REDIS_PASSWORD` from the root `.env`):
```bash
cp .env.example .env              # set the CHANGE_ME_* passwords
docker compose up -d mariadb redis
```

### 3. Environment variables
```bash
cp backend/api/.env.example backend/api/.env
cp frontend/customer-web/.env.example frontend/customer-web/.env
```
In `backend/api/.env`, set at least:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | `mysql://gcs_user:<password>@127.0.0.1:3306/gcs` |
| `REDIS_URL` | `redis://127.0.0.1:6379/0` (add `:<password>@` if Redis has one) |
| `APP_ENCRYPTION_KEY` | output of `openssl rand -base64 32` |
| `HASH_PEPPER` | output of `openssl rand -hex 32` |
| `JWT_ACCESS_SECRET` | output of `openssl rand -hex 32` |

Every other variable has a working development default. Each one is documented inline in `backend/api/.env.example`;
the full schema is `backend/api/src/config/env.ts`. The API refuses to start, with a clear message, if a required value
is missing or invalid.

Which file is for what:

| File | Used by |
| --- | --- |
| `backend/api/.env.example` | Backend API + worker in local development |
| `frontend/customer-web/.env.example` | Customer website SSR server (`API_INTERNAL_URL`, `PORT`) |
| `.env.example` (root) | Docker Compose / production: database, Redis, secrets, billing, monitoring, backups |

The admin apps need no `.env`. For production builds only, `VITE_BASE_PATH=/admin/` sets the Cafe Admin's URL prefix;
the `build:frontend` script sets it for you.

### 4. Create the database schema and demo data
```bash
pnpm db:generate                  # generate the Prisma client (no database needed)
pnpm db:deploy                    # apply all migrations
pnpm db:seed                      # demo cafe "demo-cafe", SaaS plans, platform admin (idempotent)
```

---

## How to run

### Development (hot reload)
```bash
pnpm dev                          # backend + all three frontends together
# or separately:
pnpm dev:backend                  # API on http://localhost:4000 (also runs the worker jobs in-process)
pnpm dev:frontend                 # customer site :3000, Cafe Admin :5173, Super Admin :5174
```
Open:
- Customer website: **http://demo-cafe.localhost:3000** (`*.localhost` resolves to your machine in modern browsers)
- Cafe Admin: **http://demo-cafe.localhost:5173**
- Super Admin: **http://platform.localhost:5174** (the API recognises the `platform.` host)
- Sign-in codes in development: **http://demo-cafe.localhost:4000/api/dev/outbox** (nothing is sent without
  WhatsApp/Resend credentials)
- Demo owner: `+91 9000000001`; platform admin: `platform-admin@example.com` (first sign-in enrols an authenticator app)

### Production build and start
```bash
pnpm build                        # everything (shared packages, backend, frontends)
# or separately:
pnpm build:backend                # backend/api/dist: server.js, worker.js, integrity-audit.js
pnpm build:frontend               # customer site (SSR) + both admin SPAs (dist/ folders)

pnpm start:backend                # API          (node dist/server.js)
pnpm start:worker                 # worker       (node dist/worker.js) — set RUN_WORKERS_IN_PROCESS=false for the API
pnpm start:frontend               # customer SSR (port 3000)
```
In production the admin SPAs are static files served by nginx; the customer site and the API sit behind nginx too.
The complete Docker deployment (TLS, nginx, MariaDB, Redis, worker, backups, monitoring) is in
[docs/deployment.md](docs/deployment.md):
```bash
cp .env.example .env              # fill in every CHANGE_ME_* and secret
docker compose --profile build build spa-build
docker compose --profile app up -d --build
docker compose run --rm migrate pnpm exec prisma db seed      # first install only
```

---

## Tests and quality checks
```bash
pnpm typecheck                    # strict TypeScript, all packages
pnpm lint                         # ESLint (includes a rule that blocks unscoped database access)
pnpm test                         # unit tests (112)
TEST_DATABASE_URL=mysql://gcs_user:<password>@127.0.0.1:3306/gcs_test pnpm test:integration   # 234 tests, real MariaDB + Redis
pnpm --filter @gcs/e2e reset-limits && pnpm test:e2e                                           # browser tests (needs the stack behind nginx)
pnpm --filter @gcs/api audit:integrity                                                          # read-only money/ledger audit
pnpm audit                        # dependency vulnerabilities
```

---

## API documentation

| Document | Contents |
| --- | --- |
| [docs/api.md](docs/api.md) | How the API works: tenant identification, response envelope, error codes, conventions, and every endpoint group with its behaviour |
| [docs/api-routes.md](docs/api-routes.md) | Complete reference of all **309 endpoints** (method + path) by area, with the access rules for each area. Generated from the live router: `pnpm --filter @gcs/api docs:routes` |
| `GET /api/docs/openapi.json` | OpenAPI 3.1 document for the core public endpoints |

The essentials:
- **Base path** `/api/v1`. The cafe is identified by the request's host (`demo-cafe.yourplatform.com`); a tenant id is
  never accepted from the client.
- **Responses** are `{ "ok": true, "data": … }` or
  `{ "ok": false, "error": { "code", "message", "details?", "requestId" } }`.
- **Authentication** uses an access token in `Authorization: Bearer …` plus an HttpOnly refresh cookie. Refresh and
  logout need the CSRF double-submit header `x-csrf-token`.

| Area | Prefix | Access |
| --- | --- | --- |
| Public website | `/api/v1/public` | Public (per-IP rate limit) |
| Customer sign-in / account | `/api/v1/auth`, `/api/v1/me` | WhatsApp OTP → customer token |
| Cafe Admin | `/api/v1/admin/auth`, `/api/v1/admin` | Staff token + role permission + plan feature |
| Super Admin | `/api/v1/platform/auth`, `/api/v1/platform` | Email OTP + authenticator; platform permission; audited |
| Onboarding | `/api/v1/onboarding` | Public cafe sign-up (platform domain) |
| Webhooks | `/api/v1/webhooks/…` | Razorpay / Meta, verified by signature |
| Health / docs | `/api/health/live`, `/api/health/ready`, `/api/docs/openapi.json` | Public |

---

## Documentation
- [docs/architecture.md](docs/architecture.md): system design, tenancy, auth, booking state machine, payment lifecycle
- [docs/database.md](docs/database.md): data model and ER overview
- [docs/deployment.md](docs/deployment.md): production install, DNS/TLS, custom domains, backups, monitoring, security
- [docs/runbook.md](docs/runbook.md): alert playbooks, restore procedure, incidents, go-live checklist
- [docs/production-readiness.md](docs/production-readiness.md): security, isolation, payment, performance, SEO,
  accessibility and restore audit results, plus the final acceptance matrix
- [docs/phases/](docs/phases/): delivery report for each of the 8 build phases
- [CHANGES.md](CHANGES.md): changes made when preparing this delivery package

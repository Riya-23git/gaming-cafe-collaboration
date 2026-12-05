# Design preview (frontend only, no backend)

The customer website can run **without the backend** using built-in sample data
(`frontend/customer-web/src/demo/fixtures.ts`). Use this to show the design to a client on free hosting.
Booking, sign-in and payments show a "Design preview" message until the real backend is connected.

## 1. One-time setup (Windows, macOS or Linux)

Requires **Node.js 22+**. Open a terminal in the project root (the folder that contains `pnpm-workspace.yaml`,
e.g. `E:\gaming-cafe-customer\gaming-cafe-customer`), **not** inside `frontend`:

```bash
npm install -g pnpm          # or: corepack enable
pnpm install --filter @gcs/customer-web...
```

(`'tsx' / 'vike' is not recognized` means this install step has not been run yet.)

## 2. Run it on your computer (no backend)

```bash
pnpm demo
```

Open http://localhost:3000

## 3. Build the static site for free hosting

```bash
pnpm build:demo
pnpm preview:demo            # optional: check the built site at http://localhost:4173
```

The finished site is in **`frontend/customer-web/dist/client`** (plain HTML/CSS/JS + images and videos).

## 4. Put it online (free)

- **Netlify Drop (easiest, no account setup):** open https://app.netlify.com/drop and drag the
  `frontend/customer-web/dist/client` folder onto the page. You get a public link to send to the client.
- **Netlify / Vercel from Git:** push the repo and import it. `netlify.toml` and `vercel.json` in the root
  already contain the build command and output folder.
- **Cloudflare Pages:** build command `pnpm install --filter @gcs/customer-web... && pnpm build:demo`,
  output directory `frontend/customer-web/dist/client`, environment variable `NODE_VERSION=22`.

## 5. Connecting the real backend later

Nothing else needs to change. Run the normal commands (`pnpm dev`, `pnpm build`, `pnpm start:frontend`) with the API
running: demo data is only used when the site is started or built with `--mode demo`.

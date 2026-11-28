# gaming-cafe-customer - setup

Contents: frontend/customer-web, backend/api, packages/ (shared code the apps import), root workspace files.

1. Install Node 22+ and pnpm, and Docker Desktop.
2. Copy the env examples and fill in real values:
   - .env.example -> .env
   - backend/api/.env.example -> backend/api/.env
   - frontend/customer-web/.env.example -> frontend/customer-web/.env
3. Start MariaDB + Redis: `docker compose up -d mariadb redis`
4. Install: `pnpm install` (do not use --frozen-lockfile; the lock file also lists apps left out of this zip)
5. Database: `pnpm db:generate && pnpm db:deploy && pnpm db:seed`
6. Run the API: `pnpm --filter @gcs/api dev` (http://localhost:4000)
7. Run the site: `pnpm --filter ./frontend/customer-web dev`

The database contents (games, menu, prices, bookings) are not in this zip. Restore a database backup to keep them.

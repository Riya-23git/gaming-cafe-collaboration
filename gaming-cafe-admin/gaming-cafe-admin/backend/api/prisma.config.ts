import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * DATABASE_URL is needed to migrate or seed, not to generate the client — so `prisma generate` also runs in a Docker
 * build or on a fresh clone without a database (migrate/seed then fail with Prisma's "datasource url" error).
 */
const url = process.env.DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  ...(url ? { datasource: { url, shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL } } : {}),
});

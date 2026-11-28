/**
 * Payment & ledger integrity audit (read-only). Exits 1 when a money/ledger mismatch is found.
 *   development: pnpm --filter @gcs/api audit:integrity
 *   production:  docker compose exec api node dist/integrity-audit.js
 *   --check-only:  read-only run that neither stores the report nor writes the platform log (restore drills,
 *                  where DATABASE_URL points at a restored copy).
 */
import { env } from './config/env.js';
import { runIntegrityAudit } from './modules/audit/integrity.js';
import { disconnectPrisma } from './lib/prisma.js';
import { disconnectRedis, redisReady } from './lib/redis.js';

env();
await redisReady();
const report = await runIntegrityAudit(new Date(), { record: !process.argv.includes('--check-only') });
console.log(`Integrity audit ${report.at}: ${report.tenants} cafe(s), ${report.errors} error(s), ${report.warnings} warning(s)`);
for (const t of report.byTenant) {
  console.log(`\n${t.slug}`);
  for (const f of t.findings) console.log(`  ${f.severity === 'error' ? 'ERROR  ' : 'warning'} ${f.check.padEnd(28)} ${f.entity} ${f.id}: ${f.detail}`);
}
await Promise.allSettled([disconnectPrisma(), disconnectRedis()]);
process.exit(report.errors ? 1 : 0);

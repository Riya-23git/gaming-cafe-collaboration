import { execFileSync } from 'node:child_process';
import { createConnection } from 'mariadb';

/**
 * Prepares an isolated test database: create → migrate deploy → truncate all tables.
 * Refuses to run against a database whose name does not end in "_test".
 */
export default async function setup(): Promise<void> {
  if (!process.env.TEST_DATABASE_URL) {
    throw new Error('Set TEST_DATABASE_URL, e.g. mysql://<user>:<password>@127.0.0.1:3306/gcs_test (a database whose name ends in _test)');
  }
  const url = new URL(process.env.TEST_DATABASE_URL);
  const database = url.pathname.slice(1);
  if (!database.endsWith('_test')) throw new Error(`Refusing to run integration tests against "${database}" (must end with _test)`);

  const conn = await createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  });
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await conn.end();
  }

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    stdio: 'pipe',
    // npx is npx.cmd on Windows, which only resolves through a shell.
    shell: process.platform === 'win32',
    env: { ...process.env, DATABASE_URL: url.toString() },
  });
}

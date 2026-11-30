/**
 * Sets a staff member's admin-panel username and password from the command line. Use it once for the first owner
 * (after that, the owner sets everyone else's from Admin → Staff), or to recover a forgotten owner password.
 *
 *   pnpm --filter @gcs/api staff:password -- --cafe demo-cafe --phone 9876543210 --username owner
 *   pnpm --filter @gcs/api staff:password -- --cafe demo-cafe --username owner --password "a long passphrase"
 *   pnpm --filter @gcs/api staff:password -- --cafe demo-cafe --list
 *
 * Without --password a strong random one is generated and printed once. Without --phone the staff member is found by
 * --username (to reset a password). The member's other sessions are signed out.
 */
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { basePrisma, disconnectPrisma } from '../src/lib/prisma.js';
import { hashPassword, newPasswordSchema, usernameSchema } from '../src/lib/password.js';

const { values } = parseArgs({
  options: {
    cafe: { type: 'string' },
    phone: { type: 'string' },
    username: { type: 'string' },
    password: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});

function fail(msg: string): never {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const db = basePrisma();
try {
  if (!values.cafe) fail('Give the cafe slug, e.g. --cafe demo-cafe');
  const tenant = await db.tenant.findUnique({ where: { slug: values.cafe }, select: { id: true, name: true } });
  if (!tenant) fail(`No cafe with slug "${values.cafe}"`);

  if (values.list) {
    const rows = await db.staff.findMany({ where: { tenantId: tenant.id }, include: { user: { select: { phone: true, name: true } } }, orderBy: { role: 'asc' } });
    console.table(rows.map((s) => ({ role: s.role, name: s.user.name, phone: s.user.phone, username: s.username ?? '—', password: s.passwordHash ? 'set' : '—', active: s.isActive })));
    process.exit(0);
  }

  const username = values.username ? usernameSchema.safeParse(values.username) : null;
  if (username && !username.success) fail(username.error.issues[0]?.message ?? 'Invalid username');
  if (!values.phone && !username) fail('Give --phone (to pick the staff member) and/or --username');

  const staff = values.phone
    ? await db.staff.findFirst({ where: { tenantId: tenant.id, user: { phone: { endsWith: values.phone.replace(/\D/g, '').slice(-10) } } }, include: { user: true } })
    : await db.staff.findFirst({ where: { tenantId: tenant.id, username: username!.data }, include: { user: true } });
  if (!staff) fail('No staff member found. Run with --list to see them.');

  const newUsername = username?.data ?? staff.username;
  if (!newUsername) fail('This staff member has no username yet: add --username');
  const clash = await db.staff.findFirst({ where: { tenantId: tenant.id, username: newUsername, NOT: { id: staff.id } }, select: { id: true } });
  if (clash) fail(`Username "${newUsername}" is already used by another staff member`);

  const generated = !values.password;
  const password = values.password ?? randomBytes(12).toString('base64url');
  const pw = newPasswordSchema.safeParse(password);
  if (!pw.success) fail(pw.error.issues[0]?.message ?? 'Invalid password');

  await db.staff.update({ where: { id: staff.id }, data: { username: newUsername, passwordHash: await hashPassword(password), passwordChangedAt: new Date() } });
  const open = await db.userSession.findMany({ where: { tenantId: tenant.id, staffId: staff.id, revokedAt: null }, select: { id: true } });
  const ids = open.map((s) => s.id);
  const revoked = await db.userSession.updateMany({ where: { id: { in: ids } }, data: { revokedAt: new Date(), revokeReason: 'password_reset_cli' } });
  await db.refreshToken.updateMany({ where: { sessionId: { in: ids }, revokedAt: null }, data: { revokedAt: new Date() } });

  console.log(`✔ ${tenant.name}: ${staff.user.name ?? staff.user.phone} (${staff.role})`);
  console.log(`  Username: ${newUsername}`);
  console.log(generated ? `  Password: ${password}   ← shown once; change it after signing in` : '  Password: (the one you gave)');
  if (revoked.count) console.log(`  Signed out of ${revoked.count} session(s).`);
} finally {
  await disconnectPrisma();
}

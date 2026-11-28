import { logger } from '../../lib/logger.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { onPaymentCaptured, onPurposeCaptured } from '../payments/engine.js';
import { grantMembership } from './memberships.js';
import { grantTournamentEntry, tournamentConfirmedMessage } from './tournaments.js';

export { growthAdminRouter } from './admin-routes.js';
export { growthCustomerRouter } from './customer-routes.js';

let registered = false;

/** Memberships and tournament entries are granted inside the payment capture transaction. Once per process. */
export function registerGrowthHooks(): void {
  if (registered) return;
  registered = true;
  onPurposeCaptured('MEMBERSHIP', async (tx, p) => {
    if (!p.userId || !p.metadata.planId) return null;
    const g = await grantMembership(tx, { userId: p.userId, planId: p.metadata.planId, paymentId: p.id });
    return g ? { label: g.label } : null;
  });
  onPurposeCaptured('TOURNAMENT', (tx, p) => grantTournamentEntry(tx, p));
  onPaymentCaptured(async (paymentId) => {
    const p = await tenantDb().payment.findFirst({ where: { id: paymentId, purpose: 'TOURNAMENT' }, select: { metadata: true } });
    const registrationId = (p?.metadata as { registrationId?: string } | null)?.registrationId;
    if (registrationId) await tournamentConfirmedMessage(registrationId).catch((err: unknown) => logger.warn({ err: (err as Error).message }, 'tournament message failed'));
  });
}

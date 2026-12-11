import { DEFAULT_PRICE_LIST, type PriceListInput } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { requireTenant } from '../../tenancy/context.js';
import type { tenantDb } from '../../tenancy/tenant-db.js';

/**
 * The website price list that decides session prices (Cafe Admin → Website → Price list): the published one,
 * else the default list the website shows until the cafe publishes its own.
 */
export async function loadPriceList(db: ReturnType<typeof tenantDb>): Promise<PriceListInput> {
  const tenant = requireTenant();
  const row = await db.siteContent.findFirst({ where: { key: 'priceList', locale: tenant.defaultLocale, publishedAt: { not: null } }, select: { published: true } });
  const items = (row?.published as { items?: PriceListInput['items'] } | null)?.items;
  return items?.length ? { items } : DEFAULT_PRICE_LIST;
}

/** Players a booking may have: a group size must be on the price list (1–4 by default; 5 only once a 5-person price exists). */
export function assertPlayersPriced(list: PriceListInput, players: number): void {
  if (list.items.some((r) => r.players === players)) return;
  const sizes = [...new Set(list.items.map((r) => r.players))].sort((a, b) => a - b);
  throw new AppError('VALIDATION_FAILED', `There is no price for ${players} players. Choose ${sizes.join(', ')} players.`, [{ path: 'players', message: 'No price for this many players' }]);
}

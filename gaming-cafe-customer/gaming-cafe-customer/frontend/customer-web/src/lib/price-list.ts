import { DEFAULT_PRICE_LIST, priceListRow, type PriceListInput } from '@gcs/shared';
import { usePageContext } from 'vike-react/usePageContext';
import type { PublicSiteBootstrap } from '@gcs/types';
import type { PriceListContent } from './types.js';

/** The price list that bookings are charged by: Cafe Admin → Website → Price list, else the default list. */
export function sitePriceList(site: PublicSiteBootstrap | undefined): PriceListContent {
  const p = site?.content.priceList as PriceListContent | undefined;
  return p?.items?.length ? p : DEFAULT_PRICE_LIST;
}

/** 1-hour price for one person (the "per hour" figure on setup cards), as a money string. */
export function hourFrom(list: PriceListInput): string {
  return (priceListRow(list, 1)?.price60 ?? 0).toFixed(2);
}

/** Same, for components: reads the site from the page data. */
export function useHourFrom(): string {
  const data = usePageContext().data as { site?: PublicSiteBootstrap } | undefined;
  return hourFrom(sitePriceList(data?.site));
}

/** Group sizes customers can book: exactly the sizes on the price list (5 shows only once a 5-person price exists). */
export function usePlayerSizes(): number[] {
  const data = usePageContext().data as { site?: PublicSiteBootstrap } | undefined;
  return [...new Set(sitePriceList(data?.site).items.map((r) => r.players))].filter((n) => n >= 1).sort((a, b) => a - b);
}

/** 30-minute price for one person, as a money string (setups booked in 30-minute slots). */
export function useHalfFrom(): string {
  const data = usePageContext().data as { site?: PublicSiteBootstrap } | undefined;
  return (priceListRow(sitePriceList(data?.site), 1)?.price30 ?? 0).toFixed(2);
}

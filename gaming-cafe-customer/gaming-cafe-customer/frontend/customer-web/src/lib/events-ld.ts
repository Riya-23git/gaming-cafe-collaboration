import type { Tournament } from './types.js';

/** schema.org Event for a tournament, from real tournament data only. */
export function tournamentJsonLd(origin: string, organizer: string, x: Tournament) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: x.title,
    url: `${origin}/tournaments/${x.slug}`,
    startDate: x.startsAt,
    ...(x.endsAt ? { endDate: x.endsAt } : {}),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    ...(x.description ? { description: x.description } : {}),
    ...(x.bannerUrl ? { image: x.bannerUrl.startsWith('/') ? `${origin}${x.bannerUrl}` : x.bannerUrl } : {}),
    organizer: { '@type': 'Organization', name: organizer, url: origin },
    ...(x.branch ? { location: { '@type': 'Place', name: x.branch.name, address: { '@type': 'PostalAddress', streetAddress: x.branch.addressLine1, addressLocality: x.branch.city, addressCountry: 'IN' } } } : {}),
    offers: { '@type': 'Offer', price: x.entryFee, priceCurrency: 'INR', url: `${origin}/tournaments/${x.slug}`, availability: x.status === 'PUBLISHED' && x.registeredCount < x.maxSlots ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut', validThrough: x.registrationClosesAt },
  };
}

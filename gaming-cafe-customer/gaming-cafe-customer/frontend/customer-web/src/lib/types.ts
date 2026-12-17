/** Response shapes of the public website API (/api/v1/public/*). Money is always a decimal string. */
export type ConsoleType = 'PS4' | 'PS5' | 'PS5_PRO' | 'PC' | 'VR' | 'RACING_SIM';

export interface Station {
  id: string;
  branchId: string;
  name: string;
  code: string;
  consoleType: ConsoleType;
  consoleGeneration: string | null;
  screenSizeInches: string | null;
  screenType: string | null;
  maxPlayers: number;
  controllerCount: number;
  features: string[] | null;
  images: string[] | null;
  /** Clip uploaded in the admin (Stations → Station clip); null → the bundled theme clip, if any. */
  videoUrl?: string | null;
  /** Optional setup description written in the admin (Setup management). */
  description?: string | null;
  /** Admin settings for the setup; slotMinutes "30" → 30-minute booking slots, else 1-hour. */
  specifications?: Record<string, string> | null;
  basePricePerHour: string;
  status: string;
}
export interface StationDetail extends Station {
  branch: { id: string; name: string; city: string };
  games: Array<{ id: string; title: string; slug: string; genre: string; coverImageUrl: string | null }>;
}
export interface Game {
  id: string;
  title: string;
  slug: string;
  genre: string;
  supportedConsoles: ConsoleType[];
  coverImageUrl: string | null;
  /** Clip uploaded in the admin (Games → Game clip); null → the bundled theme clip, if any. */
  videoUrl?: string | null;
  description: string | null;
  minPlayers: number;
  maxPlayers: number;
  isMultiplayer: boolean;
  isFeatured: boolean;
}
export interface LiveStation {
  id: string;
  name: string;
  code: string;
  consoleType: ConsoleType;
  branchId: string;
  state: 'FREE' | 'IN_USE' | 'MAINTENANCE';
  freeAt: string | null;
  nextBookingAt: string | null;
}
export interface LiveBoardData {
  at: string;
  stations: LiveStation[];
}
export interface Branch {
  id: string;
  name: string;
  slug: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  latitude: string | null;
  longitude: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  googleMapsUrl: string | null;
  openingHours: Record<string, Array<{ open: string; close: string }>> | null;
}
export interface MembershipPlan {
  id: string;
  name: string;
  description: string | null;
  price: string;
  durationDays: number;
  discountPercent: string;
  includedHours: string;
  benefits: string[];
  terms: string | null;
  /** Game pass: prepaid play hours sold as an offer; passKeyPrice is the lower price with the cafe's pass key. */
  isGamePass?: boolean;
  passKeyPrice?: string | null;
  /** Picture uploaded by the cafe for the pass (shown on the offer and in the home page pop-up). */
  imageUrl?: string | null;
}
/** Memberships and game passes come from the same list; they are shown in different places. */
export const onlyPasses = (plans: MembershipPlan[]) => plans.filter((p) => p.isGamePass);
export const onlyMemberships = (plans: MembershipPlan[]) => plans.filter((p) => !p.isGamePass);
export interface PricingData {
  consoles: Array<{ consoleType: ConsoleType; from: string; to: string; stations: number; maxPlayers: number }>;
  rules: Array<{ id: string; name: string; consoleType: ConsoleType | null; dayType: string; startMinute: number; endMinute: number; pricePerHour: string; extraPlayerPerHour: string | null; minPlayers: number | null; maxPlayers: number | null }>;
  memberships: MembershipPlan[];
}
export interface MenuCategory {
  id: string;
  name: string;
  slug: string;
  menuItems: Array<{ id: string; name: string; description: string | null; imageUrl: string | null; price: string; isVeg: boolean | null; isAvailable: boolean }>;
}
export interface Tournament {
  id: string;
  title: string;
  slug: string;
  bannerUrl: string | null;
  description: string | null;
  format: string;
  teamSize: number;
  entryFee: string;
  prizeInfo: { summary?: string; places?: Array<{ place: number; prize: string }> } | null;
  maxSlots: number;
  registeredCount: number;
  registrationOpensAt: string | null;
  registrationClosesAt: string;
  startsAt: string;
  endsAt: string | null;
  status: 'PUBLISHED' | 'REGISTRATION_CLOSED' | 'ONGOING' | 'COMPLETED';
  rules?: string | null;
  game: { title: string; slug: string } | null;
  branch: { name: string; city: string; addressLine1: string } | null;
}
export interface EventPackage {
  id: string;
  type: 'BIRTHDAY' | 'CORPORATE' | 'GROUP' | 'PRIVATE' | 'EDUCATION';
  title: string;
  slug: string;
  description: string | null;
  priceFrom: string;
  inclusions: string[];
  gallery: string[];
  minGuests: number | null;
  maxGuests: number | null;
  durationMinutes: number | null;
}
export interface GalleryItem {
  id: string;
  category: 'INTERIOR' | 'STATIONS' | 'TOURNAMENTS' | 'EVENTS' | 'CUSTOMERS';
  title: string | null;
  altText: string;
  imageUrl: string;
}
export interface ReviewsData {
  count: number;
  average: number | null;
  items: Array<{ id: string; rating: number; comment: string | null; date: string | null; name: string; avatarUrl: string | null }>;
}
export interface BlogSummary {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  coverImageUrl: string | null;
  category: string | null;
  authorName: string;
  publishedAt: string;
  locale: string;
}
export interface BlogPost extends BlogSummary {
  content: string;
  tags: string[] | null;
  seoTitle: string | null;
  seoDescription: string | null;
  updatedAt: string;
}
export interface AvailabilityResult {
  startAt: string;
  endAt: string;
  closed: boolean;
  available: Array<{
    id: string;
    name: string;
    code: string;
    branchId: string;
    branchName: string;
    consoleType: ConsoleType;
    maxPlayers: number;
    images: string[];
    screenSizeInches: string | null;
    screenType: string | null;
    quote: { subtotal: string; segments: Array<{ minutes: number; hourlyRate: string; ruleName: string; amount: string }> };
  }>;
}

/** CMS blocks (published content from Cafe Admin → Website). */
/** Website → Homepage facility cards (admin). */
export interface FacilitiesContent {
  items: Array<{ label: string; photoUrl: string | null; href: string | null }>;
}

/** Website → Price list (admin): one card per group size, 30-minute and 1-hour prices in rupees. */
export interface PriceListContent {
  title?: string;
  items: Array<{ players: number; price30: number; price60: number }>;
}

export interface HeroContent {
  eyebrow?: string;
  headline?: string;
  subheadline?: string;
  primaryCta?: { label: string; href: string };
  secondaryCta?: { label: string; href: string };
  media?: { type: 'image' | 'video'; url: string | null; posterUrl?: string | null; alt: string };
}
export interface ContactContent { phone?: string; whatsapp?: string; email?: string; note?: string }
export interface SocialContent { instagram?: string | null; facebook?: string | null; youtube?: string | null; x?: string | null; discord?: string | null }
export interface StatsContent { items: Array<{ label: string; value: number; suffix: string }> }
export interface ExperienceContent { items: Array<{ kind: string; title: string; description: string; imageUrl: string | null }> }
export interface FaqContent { items: Array<{ q: string; a: string }> }
export interface OffersContent { items: Array<{ kind: string; title: string; description: string; code: string; terms: string; imageUrl: string | null }> }
export interface SeoContent { title: string; description: string; ogImageUrl: string | null }
export interface PolicyContent { title: string; body: string }

/**
 * Default content every new cafe starts with. Generic, editable in Cafe Admin, and contains no
 * invented business facts (no statistics, reviews or ratings).
 */
export function defaultSiteContent(cafeName: string, city: string): Array<{ key: string; locale: string; value: object }> {
  return [
    {
      key: 'branding',
      locale: 'en',
      value: { primaryColor: '#8B5CF6', secondaryColor: '#06B6D4', accentColor: '#A3E635', logoUrl: null, faviconUrl: null, headingFont: 'Space Grotesk', bodyFont: 'Inter' },
    },
    {
      key: 'hero',
      locale: 'en',
      value: {
        eyebrow: `Gaming lounge in ${city}`,
        headline: 'LEVEL UP YOUR GAMING EXPERIENCE.',
        subheadline: 'Experience next-generation gaming, premium setups and unforgettable multiplayer sessions.',
        primaryCta: { label: 'Book Your Gaming Session', href: '/book' },
        secondaryCta: { label: 'Explore Gaming Stations', href: '/stations' },
        media: { type: 'image', url: null, alt: '' },
      },
    },
    {
      key: 'hero',
      locale: 'ta',
      value: {
        eyebrow: `${city} கேமிங் லவுஞ்ச்`,
        headline: 'உங்கள் கேமிங் அனுபவத்தை உயர்த்துங்கள்.',
        subheadline: 'அடுத்த தலைமுறை கேமிங், பிரீமியம் அமைப்புகள் மற்றும் மறக்க முடியாத மல்டிபிளேயர் அமர்வுகள்.',
        primaryCta: { label: 'உங்கள் அமர்வை முன்பதிவு செய்யுங்கள்', href: '/book' },
        secondaryCta: { label: 'நிலையங்களை ஆராயுங்கள்', href: '/stations' },
        media: { type: 'image', url: null, alt: '' },
      },
    },
    { key: 'seo', locale: 'en', value: { title: `${cafeName} — Gaming Cafe in ${city}`, description: `Book PS5, PC, VR and racing simulator sessions at ${cafeName}.`, ogImageUrl: null } },
    { key: 'stats', locale: 'en', value: { items: [] } },
  ];
}

export const DEFAULT_SEQUENCES = [
  { key: 'booking', prefix: 'BK' },
  { key: 'order', prefix: 'OD' },
  { key: 'invoice', prefix: 'INV' },
];

export const DEFAULT_WHATSAPP_TEMPLATES = [
  { key: 'otp', category: 'AUTHENTICATION', body: '{{1}} is your verification code. For your security, do not share this code.', variables: ['otp'] },
  { key: 'booking_confirmed', category: 'UTILITY', body: 'Booking {{1}} confirmed for {{2}} at {{3}}.', variables: ['bookingNumber', 'station', 'startTime'] },
  { key: 'booking_reminder', category: 'UTILITY', body: 'Reminder: your session {{1}} starts at {{2}}.', variables: ['bookingNumber', 'startTime'] },
  { key: 'booking_cancelled', category: 'UTILITY', body: 'Booking {{1}} has been cancelled.', variables: ['bookingNumber'] },
  { key: 'payment_received', category: 'UTILITY', body: 'Payment of {{1}} received for {{2}}.', variables: ['amount', 'reference'] },
  { key: 'refund_processed', category: 'UTILITY', body: 'Refund of {{1}} for {{2}} has been initiated. It reaches your {{3}} in 5–7 working days.', variables: ['amount', 'reference', 'destination'] },
  { key: 'booking_payment_late', category: 'UTILITY', body: 'Your payment of {{1}} arrived after the hold on {{2}} expired and the slot was taken. A full refund has been initiated.', variables: ['amount', 'bookingNumber'] },
  { key: 'session_ending', category: 'UTILITY', body: 'Your session on {{1}} ends at {{2}}. Want more time? Ask at the counter or extend from your booking page.', variables: ['station', 'endTime'] },
  { key: 'invoice_issued', category: 'UTILITY', body: 'Thanks for visiting! Invoice {{1}} for {{2}}: {{3}}', variables: ['invoiceNumber', 'amount', 'link'] },
  { key: 'payment_link', category: 'UTILITY', body: 'Balance of {{1}} for booking {{2}}. Pay securely here: {{3}}', variables: ['amount', 'bookingNumber', 'link'] },
  { key: 'membership_expiry', category: 'UTILITY', body: 'Your {{1}} membership ends on {{2}}. {{3}} included hours are still left. Renew from your account to keep your benefits.', variables: ['plan', 'endDate', 'hoursLeft'] },
  { key: 'tournament_registration', category: 'UTILITY', body: 'You are registered for {{1}} on {{2}}. See you there!', variables: ['tournament', 'startTime'] },
  { key: 'tournament_slot_open', category: 'UTILITY', body: 'A slot just opened in {{1}}. Open the tournament page and register to take it (first come, first served).', variables: ['tournament'] },
  { key: 'referral_reward', category: 'UTILITY', body: 'You earned {{1}} points: {{2}} played their first session with your referral. Thank you!', variables: ['points', 'friend'] },
  { key: 'waitlist_available', category: 'UTILITY', body: '{{1}} is free on {{2}}, the time you were waiting for. Book it here before someone else does: {{3}}', variables: ['station', 'time', 'link'] },
  { key: 'order_ready', category: 'UTILITY', body: 'Your order {{1}} is ready{{2}}.', variables: ['orderNumber', 'where'] },
  { key: 'birthday_offer', category: 'MARKETING', body: 'Happy birthday, {{1}}! Enjoy {{2}}% off your next session with code {{3}} (valid till {{4}}).', variables: ['name', 'percent', 'code', 'validTill'] },
] as const;

export const DEFAULT_OPENING_HOURS = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '10:00', close: '23:00' }]]));

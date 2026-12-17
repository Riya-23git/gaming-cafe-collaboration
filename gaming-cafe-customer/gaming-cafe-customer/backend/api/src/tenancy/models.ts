/**
 * Model classification for the tenant-aware data layer.
 * A unit test parses prisma/schema.prisma and fails if a model with tenant_id is missing here.
 */
export const PLATFORM_MODELS = [
  'Tenant',
  'Plan',
  'TenantSubscription',
  // Platform billing rows; cafes read their own through an explicit platform-access path.
  'SubscriptionPayment',
  'PlatformRole',
  'PlatformAdmin',
  'PlatformAuditLog',
  'TenantDomain',
  'PlatformSetting',
  'PlatformSession',
  'PlatformRefreshToken',
  'PlatformOtpRequest',
] as const;

export const TENANT_MODELS = [
  'TenantIntegration',
  'Campaign',
  'NumberSequence',
  'Branch',
  'Station',
  'StationMaintenance',
  'PricingRule',
  'Holiday',
  'User',
  'UserSession',
  'RefreshToken',
  'OtpRequest',
  'Game',
  'StationGame',
  'Booking',
  'BookingSlot',
  'BookingStatusHistory',
  'GameSession',
  'SessionEvent',
  'SessionExtension',
  'SessionAlert',
  'MenuCategory',
  'MenuItem',
  'Order',
  'OrderItem',
  'InventoryLog',
  'Payment',
  'PaymentAttempt',
  'WebhookEvent',
  'Refund',
  'LoyaltyTransaction',
  'WalletTransaction',
  'MembershipPlan',
  'UserMembership',
  'Coupon',
  'CouponRedemption',
  'Tournament',
  'TournamentTeam',
  'TournamentRegistration',
  'EventPackage',
  'EventEnquiry',
  'GamePassRequest',
  'Review',
  'Waitlist',
  'Staff',
  'StaffBranch',
  'StaffShift',
  'StaffAttendance',
  'Notification',
  'NotificationTemplate',
  'NotificationLog',
  'TaxInvoice',
  'Expense',
  'CashTransaction',
  'SiteContent',
  'BlogPost',
  'GalleryItem',
  'FileUpload',
  'AuditLog',
  'IdempotencyKey',
] as const;

export type TenantModelName = (typeof TENANT_MODELS)[number];
export type PlatformModelName = (typeof PLATFORM_MODELS)[number];

const tenantSet = new Set<string>(TENANT_MODELS);
const platformSet = new Set<string>(PLATFORM_MODELS);

export const isTenantModel = (model: string): model is TenantModelName => tenantSet.has(model);
export const isPlatformModel = (model: string): model is PlatformModelName => platformSet.has(model);

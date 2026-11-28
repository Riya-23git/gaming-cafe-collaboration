import type { StaffRole } from './domain.js';

/** Who is making the request. Resolved server-side from verified tokens only. */
export type Principal =
  | { kind: 'anonymous' }
  | { kind: 'customer'; userId: string; tenantId: string; sessionId: string }
  | { kind: 'staff'; userId: string; staffId: string; tenantId: string; role: StaffRole; sessionId: string; permissions: string[]; impersonatorId?: string | null }
  | { kind: 'platform_admin'; adminId: string; roleCode: string; sessionId: string; permissions: string[] };

export type AccessTokenType = 'customer' | 'staff' | 'platform';

export interface OtpRequestResult {
  requestId: string;
  channel: 'WHATSAPP' | 'SMS' | 'EMAIL';
  destinationHint: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface SessionTokens {
  accessToken: string;
  accessTokenExpiresAt: string;
}

export interface CustomerProfile {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  emailVerified: boolean;
  locale: string;
  loyaltyPoints: number;
  walletBalance: string;
  whatsappOptIn: boolean;
  marketingConsent: boolean;
  /** YYYY-MM-DD, for birthday offers. */
  dateOfBirth: string | null;
  referralCode: string;
}

export interface StaffProfile {
  staffId: string;
  userId: string;
  name: string | null;
  phone: string;
  role: StaffRole;
  permissions: string[];
  totpEnabled: boolean;
  tenant: { id: string; slug: string; name: string };
  /** Present when a platform administrator is signed in as this staff member (support access). */
  impersonation?: { adminName: string; reason: string; expiresAt: string } | null;
}

export interface PlatformAdminProfile {
  id: string;
  email: string;
  name: string;
  roleCode: string;
  permissions: string[];
}

/** Second step after a successful first factor when MFA is needed. */
export type MfaChallenge =
  | { mfa: 'totp'; mfaToken: string }
  | { mfa: 'enroll'; mfaToken: string; otpauthUrl: string; secret: string };

export type LoginResult<P> = ({ mfa: 'none' } & SessionTokens & { profile: P }) | MfaChallenge;

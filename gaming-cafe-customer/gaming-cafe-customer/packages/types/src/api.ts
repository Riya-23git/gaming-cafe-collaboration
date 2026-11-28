/**
 * Consistent API envelope used by every endpoint.
 * Success: { ok: true, data, meta? }   Failure: { ok: false, error }
 */
export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta?: ApiMeta;
}

export interface ApiMeta {
  requestId?: string;
  page?: number;
  pageSize?: number;
  total?: number;
  nextCursor?: string | null;
}

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  requestId?: string;
  details?: unknown;
}

export interface ApiFailure {
  ok: false;
  error: ApiErrorBody;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export const ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'TENANT_NOT_FOUND',
  'TENANT_SUSPENDED',
  'TENANT_INACTIVE',
  'TENANT_CONTEXT_MISSING',
  'CROSS_TENANT_REFERENCE',
  'RATE_LIMITED',
  'ACCOUNT_LOCKED',
  'OTP_INVALID',
  'OTP_EXPIRED',
  'OTP_DELIVERY_UNAVAILABLE',
  'RECOVERY_UNAVAILABLE',
  'MFA_REQUIRED',
  'REFRESH_RACE',
  'CSRF_FAILED',
  'PLAN_LIMIT_REACHED',
  'FEATURE_NOT_AVAILABLE',
  'SLOT_UNAVAILABLE',
  'INVALID_STATE_TRANSITION',
  'PAYMENT_VERIFICATION_FAILED',
  'IDEMPOTENCY_CONFLICT',
  'SERVICE_UNAVAILABLE',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

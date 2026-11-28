import type { ErrorCode } from '@gcs/types';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TENANT_NOT_FOUND: 404,
  TENANT_SUSPENDED: 403,
  TENANT_INACTIVE: 402,
  TENANT_CONTEXT_MISSING: 500,
  CROSS_TENANT_REFERENCE: 422,
  RATE_LIMITED: 429,
  ACCOUNT_LOCKED: 423,
  OTP_INVALID: 400,
  OTP_EXPIRED: 400,
  OTP_DELIVERY_UNAVAILABLE: 503,
  RECOVERY_UNAVAILABLE: 422,
  MFA_REQUIRED: 401,
  REFRESH_RACE: 409,
  CSRF_FAILED: 403,
  PLAN_LIMIT_REACHED: 402,
  FEATURE_NOT_AVAILABLE: 403,
  SLOT_UNAVAILABLE: 409,
  INVALID_STATE_TRANSITION: 409,
  PAYMENT_VERIFICATION_FAILED: 400,
  IDEMPOTENCY_CONFLICT: 409,
  SERVICE_UNAVAILABLE: 503,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    status?: number,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status ?? STATUS_BY_CODE[code];
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`);

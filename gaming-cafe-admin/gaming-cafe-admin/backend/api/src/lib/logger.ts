import { pino } from 'pino';
import { env } from '../config/env.js';

/**
 * Structured logger. Secrets, tokens, OTPs and cookies are redacted at the logger level so a
 * careless `log.info({ body })` cannot leak them.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["x-hub-signature-256"]',
  'req.headers["x-razorpay-signature"]',
  'res.headers["set-cookie"]',
  '*.otp',
  '*.code',
  '*.otpCode',
  '*.password',
  '*.secret',
  '*.secrets',
  '*.secretsEnc',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.keySecret',
  '*.webhookSecret',
  '*.apiKey',
  '*.totpSecret',
  '*.totpSecretEnc',
  '*.cardNumber',
  '*.cvv',
  '*.appSecret',
  '*.webhookVerifyToken',
  '*.mfaToken',
  '*.ticket',
  '*.keySecretEnc',
  '*.verificationToken',
];

export const logger = pino({
  level: env().NODE_ENV === 'test' ? 'silent' : env().LOG_LEVEL,
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  base: { service: 'gcs-api' },
  timestamp: pino.stdTimeFunctions.isoTime,
  ...(env().NODE_ENV === 'development' ? { transport: { target: 'pino-pretty', options: { singleLine: true } } } : {}),
});

export type Logger = typeof logger;

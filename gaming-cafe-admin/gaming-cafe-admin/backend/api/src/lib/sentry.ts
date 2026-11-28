import * as Sentry from '@sentry/node';
import { env } from '../config/env.js';

/**
 * Error reporting to Sentry, only when SENTRY_DSN is set. No PII by default; request headers, cookies and bodies are
 * stripped before an event leaves the process (tokens, OTPs and payment data must never be sent anywhere).
 */
let enabled = false;

export function initSentry(service: 'api' | 'worker'): void {
  const e = env();
  if (!e.SENTRY_DSN || enabled) return;
  Sentry.init({
    dsn: e.SENTRY_DSN,
    environment: e.SENTRY_ENVIRONMENT ?? e.NODE_ENV,
    ...(e.RELEASE ? { release: e.RELEASE } : {}),
    sendDefaultPii: false,
    tracesSampleRate: 0,
    initialScope: { tags: { service } },
    beforeSend(event) {
      if (event.request) {
        delete event.request.headers;
        delete event.request.cookies;
        delete event.request.data;
        delete event.request.query_string;
      }
      delete event.user;
      return event;
    },
  });
  enabled = true;
}

export function captureError(err: unknown, context: Record<string, string | number | null | undefined> = {}): void {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    for (const [k, v] of Object.entries(context)) if (v !== undefined && v !== null) scope.setTag(k, String(v));
    Sentry.captureException(err);
  });
}

export async function flushSentry(timeoutMs = 2_000): Promise<void> {
  if (enabled) await Sentry.flush(timeoutMs).catch(() => undefined);
}

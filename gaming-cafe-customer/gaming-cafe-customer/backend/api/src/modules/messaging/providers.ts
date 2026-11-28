import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { platformKey } from '../../tenancy/keys.js';

/** Result of a provider call. `retryable` drives BullMQ retries. */
export type SendResult = { ok: true; providerMessageId: string | null } | { ok: false; error: string; retryable: boolean };

export interface WhatsAppConfig {
  phoneNumberId: string;
  accessToken: string;
}

export interface WhatsAppTemplateMessage {
  to: string; // E.164
  templateName: string;
  language: string;
  bodyParams: string[];
  /** Authentication templates require the code again as the copy-code button parameter. */
  copyCodeButton?: string;
}

/** Meta WhatsApp Business Cloud API — template messages. */
export async function sendWhatsAppTemplate(cfg: WhatsAppConfig, msg: WhatsAppTemplateMessage, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const components: unknown[] = [{ type: 'body', parameters: msg.bodyParams.map((text) => ({ type: 'text', text })) }];
  if (msg.copyCodeButton) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: msg.copyCodeButton }] });
  try {
    const res = await fetchImpl(`https://graph.facebook.com/${env().WHATSAPP_GRAPH_API_VERSION}/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: msg.to.replace(/^\+/, ''),
        type: 'template',
        template: { name: msg.templateName, language: { code: msg.language }, components },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { messages?: Array<{ id: string }>; error?: { message?: string; code?: number } };
    if (res.ok && body.messages?.[0]?.id) return { ok: true, providerMessageId: body.messages[0].id };
    const code = body.error?.code;
    // 4xx config/template errors are permanent; 429/5xx and throttling (130429, 131048, 131056) are retryable.
    const retryable = res.status >= 500 || res.status === 429 || code === 130429 || code === 131048 || code === 131056;
    return { ok: false, error: `WhatsApp ${res.status}${code ? ` (${code})` : ''}: ${body.error?.message ?? 'send failed'}`, retryable };
  } catch (err) {
    return { ok: false, error: `WhatsApp network error: ${(err as Error).message}`, retryable: true };
  }
}

/** Transactional email through Resend's HTTP API (platform-level key). */
export async function sendEmail(to: string, subject: string, text: string, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const apiKey = env().RESEND_API_KEY;
  if (!apiKey) return { ok: false, error: 'Email provider not configured', retryable: false };
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env().EMAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (res.ok) return { ok: true, providerMessageId: body.id ?? null };
    return { ok: false, error: `Resend ${res.status}: ${body.message ?? 'send failed'}`, retryable: res.status >= 500 || res.status === 429 };
  } catch (err) {
    return { ok: false, error: `Email network error: ${(err as Error).message}`, retryable: true };
  }
}

/**
 * DEVELOPMENT/TEST ONLY outbox. Used instead of real providers when NODE_ENV !== 'production' and the
 * tenant has no provider configured. Messages (including OTP text) are kept in Redis for 1 hour so a
 * developer can read them at GET /api/dev/outbox. Never enabled in production (see `devOutboxEnabled`).
 */
export interface OutboxMessage {
  channel: 'WHATSAPP' | 'EMAIL';
  to: string;
  text: string;
  at: string;
  tenantId: string | null;
}

export function devOutboxEnabled(): boolean {
  return env().NODE_ENV !== 'production';
}

const OUTBOX_KEY = () => platformKey('dev-outbox');

export async function pushDevOutbox(msg: OutboxMessage): Promise<SendResult> {
  if (!devOutboxEnabled()) return { ok: false, error: 'Dev outbox disabled in production', retryable: false };
  await redis().multi().lpush(OUTBOX_KEY(), JSON.stringify(msg)).ltrim(OUTBOX_KEY(), 0, 49).expire(OUTBOX_KEY(), 3600).exec();
  logger.info({ channel: msg.channel, to: msg.to }, 'message delivered to DEV outbox (not sent)');
  return { ok: true, providerMessageId: null };
}

export async function readDevOutbox(): Promise<OutboxMessage[]> {
  if (!devOutboxEnabled()) return [];
  const items = await redis().lrange(OUTBOX_KEY(), 0, 49);
  return items.map((i) => JSON.parse(i) as OutboxMessage);
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { loadIntegration } from '../messaging/integrations.js';

/**
 * Razorpay REST client for ONE cafe (settlement model TENANT_DIRECT): every call uses the cafe's own
 * key id/secret, decrypted per request from tenant_integrations. Secrets never leave this module.
 * Amounts cross this boundary in paise (integers), as Razorpay expects.
 */
export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string | null;
}

export interface RzOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string | null;
  status: 'created' | 'attempted' | 'paid';
  notes?: Record<string, string>;
}
export interface RzPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  method?: string;
  amount_refunded?: number;
  error_code?: string | null;
  error_description?: string | null;
  created_at?: number;
}
export interface RzPaymentLink {
  id: string;
  short_url: string;
  status: 'created' | 'partially_paid' | 'paid' | 'cancelled' | 'expired';
  amount: number;
  amount_paid?: number;
  reference_id?: string;
  payments?: Array<{ payment_id: string; amount: number; status: string; method?: string }> | null;
}
export interface RzSubscription {
  id: string;
  plan_id: string;
  status: 'created' | 'authenticated' | 'active' | 'pending' | 'halted' | 'cancelled' | 'completed' | 'expired';
  short_url?: string;
  current_start: number | null;
  current_end: number | null;
  notes?: Record<string, string>;
}
export interface RzRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: 'pending' | 'processed' | 'failed';
}

export class RazorpayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Network errors and 5xx may succeed later; 4xx will not. */
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

interface RzpPublic {
  keyId: string;
}
interface RzpSecrets {
  keySecret?: string;
  webhookSecret?: string;
}

/** The cafe's Razorpay credentials, or null when online payments are not set up (or disabled/invalid). */
export async function razorpayCredentials(): Promise<RazorpayCredentials | null> {
  const rz = await loadIntegration<RzpPublic, RzpSecrets>('RAZORPAY');
  if (!rz?.publicConfig.keyId || !rz.secrets?.keySecret || rz.status === 'DISABLED' || rz.status === 'INVALID') return null;
  return { keyId: rz.publicConfig.keyId, keySecret: rz.secrets.keySecret, webhookSecret: rz.secrets.webhookSecret ?? null };
}

export async function requireRazorpay(): Promise<RazorpayCredentials> {
  const c = await razorpayCredentials();
  if (!c) throw new AppError('BAD_REQUEST', 'Online payment is not available at this cafe right now');
  return c;
}

async function call<T>(creds: RazorpayCredentials, method: 'GET' | 'POST' | 'PATCH', path: string, body?: object, idempotencyKey?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${env().RAZORPAY_API_BASE}${path}`, {
      method,
      headers: {
        authorization: `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`,
        'content-type': 'application/json',
        ...(idempotencyKey ? { 'x-idempotency-key': idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new RazorpayError(0, 'NETWORK', 'Could not reach Razorpay', true);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const err = (json as { error?: { code?: string; description?: string } } | null)?.error;
    throw new RazorpayError(res.status, err?.code ?? `HTTP_${res.status}`, err?.description ?? `Razorpay returned ${res.status}`, res.status >= 500 || res.status === 429);
  }
  return json as T;
}

export const razorpay = {
  createOrder: (c: RazorpayCredentials, amountPaise: number, receipt: string, notes: Record<string, string>) =>
    call<RzOrder>(c, 'POST', '/orders', { amount: amountPaise, currency: 'INR', receipt, notes, payment_capture: 1 }),
  fetchPayment: (c: RazorpayCredentials, paymentId: string) => call<RzPayment>(c, 'GET', `/payments/${encodeURIComponent(paymentId)}`),
  orderPayments: (c: RazorpayCredentials, orderId: string) => call<{ items: RzPayment[] }>(c, 'GET', `/orders/${encodeURIComponent(orderId)}/payments`),
  capture: (c: RazorpayCredentials, paymentId: string, amountPaise: number) => call<RzPayment>(c, 'POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: 'INR' }),
  refund: (c: RazorpayCredentials, paymentId: string, amountPaise: number, idempotencyKey: string, notes: Record<string, string>) =>
    call<RzRefund>(c, 'POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, speed: 'normal', notes, receipt: idempotencyKey.slice(0, 40) }, idempotencyKey),
  /** Payment Links: used at the counter for "online" payments (QR on screen + link on WhatsApp). */
  createPaymentLink: (c: RazorpayCredentials, input: { amountPaise: number; referenceId: string; description: string; contact?: string | null; name?: string | null; expireBy: number; notes: Record<string, string> }) =>
    call<RzPaymentLink>(c, 'POST', '/payment_links', {
      amount: input.amountPaise,
      currency: 'INR',
      accept_partial: false,
      reference_id: input.referenceId,
      description: input.description.slice(0, 2048),
      ...(input.contact ? { customer: { contact: input.contact, ...(input.name ? { name: input.name } : {}) } } : {}),
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: input.expireBy,
      notes: input.notes,
    }),
  fetchPaymentLink: (c: RazorpayCredentials, id: string) => call<RzPaymentLink>(c, 'GET', `/payment_links/${encodeURIComponent(id)}`),
  cancelPaymentLink: (c: RazorpayCredentials, id: string) => call<RzPaymentLink>(c, 'POST', `/payment_links/${encodeURIComponent(id)}/cancel`, {}),
  /** Subscriptions (platform SaaS billing, with the PLATFORM's Razorpay account). */
  createSubscription: (c: RazorpayCredentials, input: { planId: string; totalCount: number; notes: Record<string, string>; startAt?: number }) =>
    call<RzSubscription>(c, 'POST', '/subscriptions', { plan_id: input.planId, total_count: input.totalCount, customer_notify: 1, notes: input.notes, ...(input.startAt ? { start_at: input.startAt } : {}) }),
  fetchSubscription: (c: RazorpayCredentials, id: string) => call<RzSubscription>(c, 'GET', `/subscriptions/${encodeURIComponent(id)}`),
  updateSubscription: (c: RazorpayCredentials, id: string, planId: string, when: 'now' | 'cycle_end') => call<RzSubscription>(c, 'PATCH', `/subscriptions/${encodeURIComponent(id)}`, { plan_id: planId, schedule_change_at: when }),
  cancelSubscription: (c: RazorpayCredentials, id: string, atCycleEnd: boolean) => call<RzSubscription>(c, 'POST', `/subscriptions/${encodeURIComponent(id)}/cancel`, { cancel_at_cycle_end: atCycleEnd ? 1 : 0 }),
  listPayments: (c: RazorpayCredentials, fromUnix: number, toUnix: number, skip = 0) => call<{ items: RzPayment[]; count: number }>(c, 'GET', `/payments?from=${fromUnix}&to=${toUnix}&count=100&skip=${skip}`),
};

const hmacHex = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Checkout handler signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
export function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string, keySecret: string): boolean {
  return safeEqual(hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
}

/** Webhook signature: HMAC_SHA256(raw request body, webhook secret) in X-Razorpay-Signature. */
export function verifyWebhookSignature(rawBody: Buffer, signature: string | undefined, webhookSecret: string): boolean {
  return Boolean(signature) && safeEqual(hmacHex(webhookSecret, rawBody), signature!);
}

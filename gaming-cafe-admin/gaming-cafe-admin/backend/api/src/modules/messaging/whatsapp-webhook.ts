import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { logger } from '../../lib/logger.js';
import { requireTenantHost } from '../../http/middleware/tenant.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { loadIntegration } from './integrations.js';

/**
 * WhatsApp Cloud API webhook, on each cafe's own host (/api/v1/webhooks/whatsapp, set up in the cafe's Meta app):
 *  - GET: Meta's subscription check (hub.verify_token must equal the cafe's verify token);
 *  - POST: signed with the app secret (X-Hub-Signature-256 over the raw body). Message statuses
 *    (sent → delivered → read, or failed) update the delivery log and the notification; a customer replying STOP
 *    withdraws marketing consent. Nothing else from incoming messages is stored.
 */
export const whatsappWebhookRouter: Router = Router();

interface WaSecrets {
  accessToken?: string;
  appSecret?: string;
  webhookVerifyToken?: string;
}
type WaStatus = 'sent' | 'delivered' | 'read' | 'failed';
interface WaPayload {
  entry?: Array<{ changes?: Array<{ value?: { statuses?: Array<{ id: string; status: WaStatus; errors?: Array<{ title?: string; message?: string }> }>; messages?: Array<{ from: string; type?: string; text?: { body?: string }; button?: { text?: string } }> } }> }>;
}

const RANK: Record<string, number> = { QUEUED: 0, FAILED: 1, SKIPPED: 1, SENT: 2, DELIVERED: 3, READ: 4 };
const MAP: Record<WaStatus, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = { sent: 'SENT', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED' };
const STOP_WORDS = /^\s*(stop|unsubscribe|stop all|opt out|optout)\s*$/i;

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

whatsappWebhookRouter.get('/', requireTenantHost, async (req, res) => {
  const wa = await loadIntegration<object, WaSecrets>('WHATSAPP_CLOUD');
  const token = wa?.secrets?.webhookVerifyToken;
  if (req.query['hub.mode'] === 'subscribe' && token && typeof req.query['hub.verify_token'] === 'string' && safeEqual(req.query['hub.verify_token'], token)) {
    res.type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    return;
  }
  res.status(403).json({ ok: false, error: { code: 'FORBIDDEN', message: 'Verification failed' } });
});

whatsappWebhookRouter.post('/', requireTenantHost, express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const wa = await loadIntegration<object, WaSecrets>('WHATSAPP_CLOUD');
  const secret = wa?.secrets?.appSecret;
  const sig = req.get('x-hub-signature-256') ?? '';
  if (!secret || !safeEqual(sig, `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`)) {
    logger.warn('whatsapp webhook with a missing or invalid signature');
    res.status(401).json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature' } });
    return;
  }
  let body: WaPayload;
  try {
    body = JSON.parse(raw.toString('utf8')) as WaPayload;
  } catch {
    res.status(400).json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON' } });
    return;
  }
  const db = tenantDb();
  let statuses = 0;
  let optOuts = 0;
  for (const change of (body.entry ?? []).flatMap((e) => e.changes ?? [])) {
    for (const st of change.value?.statuses ?? []) {
      const next = MAP[st.status];
      if (!next) continue;
      const log = await db.notificationLog.findFirst({ where: { providerMessageId: st.id } });
      if (!log) continue;
      // Statuses can arrive out of order: never move backwards (read stays read).
      if ((RANK[next] ?? 0) <= (RANK[log.status] ?? 0) && next !== 'FAILED') continue;
      const error = next === 'FAILED' ? (st.errors?.[0]?.message ?? st.errors?.[0]?.title ?? 'Delivery failed').slice(0, 1000) : null;
      await db.notificationLog.update({ where: { id: log.id }, data: { status: next, ...(error ? { error } : {}) } });
      if (log.notificationId) {
        const n = await db.notification.findFirst({ where: { id: log.notificationId }, select: { status: true } });
        if (n && (next === 'FAILED' ? n.status === 'SENT' : (RANK[next] ?? 0) > (RANK[n.status] ?? 0))) await db.notification.update({ where: { id: log.notificationId }, data: { status: next } });
      }
      statuses += 1;
    }
    for (const m of change.value?.messages ?? []) {
      const text = m.text?.body ?? m.button?.text ?? '';
      if (!STOP_WORDS.test(text)) continue;
      const phone = `+${m.from.replace(/\D/g, '')}`;
      const u = await db.user.findFirst({ where: { phone, marketingConsent: true }, select: { id: true } });
      if (!u) continue;
      await db.user.update({ where: { id: u.id }, data: { marketingConsent: false, marketingConsentAt: null } });
      await audit({ action: 'customer.marketing_opt_out', entityType: 'user', entityId: u.id, after: { via: 'whatsapp_stop' } });
      optOuts += 1;
    }
  }
  res.json({ ok: true, data: { statuses, optOuts } });
});

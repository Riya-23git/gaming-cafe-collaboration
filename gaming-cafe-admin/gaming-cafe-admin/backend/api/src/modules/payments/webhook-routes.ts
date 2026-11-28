import express, { Router } from 'express';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenantHost } from '../../http/middleware/tenant.js';
import { requireTenantId } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { applyCapture, failRefund, markFailed, markRefundProcessed, syncProviderPayment } from './engine.js';
import { razorpayCredentials, verifyWebhookSignature, type RzPayment, type RzPaymentLink, type RzRefund } from './razorpay.js';

/**
 * POST /api/v1/webhooks/razorpay on the CAFE's host (each cafe registers its own webhook URL and secret).
 *  - signature verified on the raw body with the cafe's webhook secret (never the JSON re-serialisation);
 *  - every event stored in webhook_events with UNIQUE(tenant, provider, event_id): duplicates are no-ops
 *    (mandatory #7) while an event that failed earlier is processed again on redelivery;
 *  - processing funnels into the same idempotent routines as the checkout callback.
 */
export const webhookRouter: Router = Router();

interface RzWebhook {
  event: string;
  payload: { payment?: { entity: RzPayment }; refund?: { entity: RzRefund }; payment_link?: { entity: RzPaymentLink } };
}

webhookRouter.post('/razorpay', requireTenantHost, express.raw({ type: '*/*', limit: '512kb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const creds = await razorpayCredentials();
  if (!creds?.webhookSecret) {
    res.status(400).json({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Webhooks are not configured for this cafe' } });
    return;
  }
  if (!verifyWebhookSignature(raw, req.get('x-razorpay-signature'), creds.webhookSecret)) {
    logger.warn({ eventId: req.get('x-razorpay-event-id') }, 'razorpay webhook with invalid signature');
    res.status(400).json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature' } });
    return;
  }
  let body: RzWebhook;
  try {
    body = JSON.parse(raw.toString('utf8')) as RzWebhook;
  } catch {
    res.status(400).json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON' } });
    return;
  }
  const eventId = req.get('x-razorpay-event-id') ?? `${body.event}:${body.payload.payment?.entity.id ?? body.payload.refund?.entity.id ?? 'unknown'}`;
  const db = tenantDb();

  let event;
  try {
    event = await db.webhookEvent.create({ data: { tenantId: requireTenantId(), provider: 'RAZORPAY', eventId, eventType: body.event.slice(0, 80), signatureValid: true, payload: body as unknown as Prisma.InputJsonValue, status: 'RECEIVED', attempts: 1 } });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    const existing = await db.webhookEvent.findFirstOrThrow({ where: { provider: 'RAZORPAY', eventId } });
    if (existing.status === 'PROCESSED' || existing.status === 'IGNORED') {
      res.json({ ok: true, data: { duplicate: true } });
      return;
    }
    event = await db.webhookEvent.update({ where: { id: existing.id }, data: { attempts: { increment: 1 } } });
  }

  try {
    const status = await processEvent(body);
    await db.webhookEvent.update({ where: { id: event.id }, data: { status, processedAt: new Date(), error: null } });
    res.json({ ok: true, data: { status } });
  } catch (err) {
    const message = (err as Error).message.slice(0, 1000);
    await db.webhookEvent.update({ where: { id: event.id }, data: { status: 'FAILED', error: message } });
    logger.error({ eventId, event: body.event, err: message }, 'razorpay webhook processing failed');
    // Non-2xx makes Razorpay redeliver; the stored FAILED event is then processed again.
    res.status(500).json({ ok: false, error: { code: 'PROCESSING_FAILED', message: 'Will retry' } });
  }
});

async function processEvent(body: RzWebhook): Promise<'PROCESSED' | 'IGNORED'> {
  const db = tenantDb();
  const actor = { type: 'WEBHOOK' as const, id: null };
  switch (body.event) {
    case 'payment.captured':
    case 'payment.authorized':
    case 'order.paid':
    case 'payment.failed': {
      const entity = body.payload.payment?.entity;
      if (!entity?.order_id) return 'IGNORED';
      const p = await db.payment.findFirst({ where: { providerOrderId: entity.order_id } });
      if (!p) return 'IGNORED'; // not ours (e.g. a payment link created outside the platform)
      if (body.event === 'payment.failed') {
        await markFailed(p.id, entity);
        return 'PROCESSED';
      }
      await syncProviderPayment(p.id, entity, actor);
      return 'PROCESSED';
    }
    // Counter payment links: the payment's order is Razorpay's own, so the link id is how we find our row.
    case 'payment_link.paid': {
      const link = body.payload.payment_link?.entity;
      const entity = body.payload.payment?.entity;
      if (!link?.id || !entity) return 'IGNORED';
      const p = await db.payment.findFirst({ where: { providerOrderId: link.id } });
      if (!p) return 'IGNORED';
      await applyCapture(p.id, { providerPaymentId: entity.id, amountPaise: entity.amount, method: entity.method ?? 'online' }, actor);
      return 'PROCESSED';
    }
    case 'refund.processed': {
      const r = body.payload.refund?.entity;
      if (!r) return 'IGNORED';
      await markRefundProcessed(r.id);
      return 'PROCESSED';
    }
    case 'refund.failed': {
      const r = body.payload.refund?.entity;
      if (!r) return 'IGNORED';
      const row = await db.refund.findFirst({ where: { providerRefundId: r.id } });
      if (!row) return 'IGNORED';
      await failRefund(row.id, 'Razorpay reported the refund as failed');
      return 'PROCESSED';
    }
    default:
      return 'IGNORED';
  }
}

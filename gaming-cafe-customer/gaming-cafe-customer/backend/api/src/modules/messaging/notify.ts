import { UnrecoverableError, type Job, type Queue } from 'bullmq';
import { DEFAULT_WHATSAPP_TEMPLATES } from '../onboarding/defaults.js';
import { logger } from '../../lib/logger.js';
import { requireTenantId } from '../../tenancy/context.js';
import { enqueueTenantJob, type TenantJobData } from '../../tenancy/queue.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { loadIntegration } from './integrations.js';
import { devOutboxEnabled, pushDevOutbox, sendWhatsAppTemplate, type SendResult } from './providers.js';

/**
 * Customer WhatsApp notifications (booking confirmed, reminder, cancelled, payment, refund).
 * Each message is a `notifications` row (QUEUED → SENT/FAILED/SKIPPED) plus one `notification_logs` row
 * per attempt, so failures are visible in Cafe Admin and can be re-sent (mandatory #13). The DB row is
 * the source of truth: if Redis loses the job, the maintenance sweep re-enqueues QUEUED rows (#10).
 */
export interface NotifyJob {
  notificationId: string;
}

let queueRef: (() => Queue<TenantJobData<NotifyJob>>) | undefined;
/** Wired by delivery.ts (shares the notifications queue with OTP jobs). */
export function bindNotifyQueue(q: () => Queue<TenantJobData<NotifyJob>>) {
  queueRef = q;
}

export async function enqueueNotification(notificationId: string): Promise<void> {
  if (!queueRef) throw new Error('notify queue not bound');
  await enqueueTenantJob(queueRef(), 'notify', { notificationId }, { jobId: `notify-${notificationId}`, attempts: 4, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: true, removeOnFail: { age: 7 * 86_400 } });
}

/**
 * Records and queues a WhatsApp message for a customer. Never throws for delivery problems: a booking or
 * payment must not fail because a message could not be queued (the sweep retries QUEUED rows).
 */
export async function notifyCustomer(input: { userId: string; templateKey: string; params: string[]; title: string; data: Record<string, string> }): Promise<string | null> {
  const db = tenantDb();
  try {
    const user = await db.user.findFirst({ where: { id: input.userId }, select: { phone: true, whatsappOptIn: true } });
    if (!user) return null;
    const n = await db.notification.create({
      data: {
        tenantId: requireTenantId(),
        userId: input.userId,
        channel: 'WHATSAPP',
        templateKey: input.templateKey,
        title: input.title,
        body: input.params.join(' | ').slice(0, 1000),
        data: { ...input.data, params: input.params },
        status: 'QUEUED',
      },
    });
    try {
      await enqueueNotification(n.id);
    } catch (err) {
      logger.warn({ err: (err as Error).message, notificationId: n.id }, 'notification enqueue failed; sweep will retry');
    }
    return n.id;
  } catch (err) {
    logger.error({ err: (err as Error).message, templateKey: input.templateKey }, 'could not record notification');
    return null;
  }
}

const render = (body: string, params: string[]) => body.replace(/\{\{(\d+)\}\}/g, (_m, i: string) => params[Number(i) - 1] ?? '');

export async function deliverNotification(job: Job<TenantJobData<NotifyJob>>): Promise<void> {
  const db = tenantDb();
  const tenantId = requireTenantId();
  const n = await db.notification.findFirst({ where: { id: job.data.payload.notificationId }, include: { user: { select: { phone: true, marketingConsent: true, whatsappOptIn: true } } } });
  if (!n || n.status === 'SENT' || n.status === 'DELIVERED' || n.status === 'READ' || n.status === 'SKIPPED' || !n.user) return;
  const params = ((n.data as { params?: string[] } | null)?.params ?? []).map(String);
  const template = await db.notificationTemplate.findFirst({ where: { key: n.templateKey ?? '', channel: 'WHATSAPP', isActive: true }, orderBy: { locale: 'asc' } });
  // Promotions are re-checked at delivery: consent withdrawn after queueing (e.g. replied STOP) → not sent.
  const category = template?.category ?? DEFAULT_WHATSAPP_TEMPLATES.find((d) => d.key === n.templateKey)?.category;
  if (category === 'MARKETING' && !(n.user.marketingConsent && n.user.whatsappOptIn)) {
    await db.notification.update({ where: { id: n.id }, data: { status: 'SKIPPED' } });
    await db.notificationLog.create({ data: { tenantId, notificationId: n.id, channel: 'WHATSAPP', recipient: n.user.phone, templateKey: n.templateKey, status: 'SKIPPED', attempt: job.attemptsMade + 1, error: 'No marketing consent', payload: { notificationId: n.id } } });
    return;
  }
  const wa = await loadIntegration<{ phoneNumberId: string; templateLanguage?: string }, { accessToken?: string }>('WHATSAPP_CLOUD');

  let result: SendResult;
  let skipped = false;
  if (wa?.secrets?.accessToken && wa.status !== 'DISABLED') {
    result = await sendWhatsAppTemplate(
      { phoneNumberId: wa.publicConfig.phoneNumberId, accessToken: wa.secrets.accessToken },
      { to: n.user.phone, templateName: template?.providerTemplateName ?? n.templateKey ?? 'notification', language: wa.publicConfig.templateLanguage ?? 'en', bodyParams: params },
    );
  } else if (devOutboxEnabled()) {
    result = await pushDevOutbox({ channel: 'WHATSAPP', to: n.user.phone, text: render(template?.body ?? n.title, params), at: new Date().toISOString(), tenantId });
  } else {
    skipped = true;
    result = { ok: false, error: 'WhatsApp is not configured for this cafe', retryable: false };
  }

  const attempt = job.attemptsMade + 1;
  const finalAttempt = !result.ok && (!result.retryable || attempt >= (job.opts.attempts ?? 1));
  await db.notificationLog.create({
    data: { tenantId, notificationId: n.id, channel: 'WHATSAPP', recipient: n.user.phone, templateKey: n.templateKey, providerMessageId: result.ok ? result.providerMessageId : null, status: result.ok ? 'SENT' : skipped ? 'SKIPPED' : 'FAILED', attempt, error: result.ok ? null : result.error.slice(0, 1000), payload: { notificationId: n.id } },
  });
  if (result.ok || finalAttempt) await db.notification.update({ where: { id: n.id }, data: { status: result.ok ? 'SENT' : skipped ? 'SKIPPED' : 'FAILED' } });
  if (!result.ok) {
    logger.warn({ notificationId: n.id, error: result.error }, 'notification delivery failed');
    if (!result.retryable) throw new UnrecoverableError(result.error);
    throw new Error(result.error);
  }
}

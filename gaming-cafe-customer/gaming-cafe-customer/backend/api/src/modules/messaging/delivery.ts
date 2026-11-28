import { Queue, Worker, UnrecoverableError, type Job } from 'bullmq';
import { env } from '../../config/env.js';
import { decryptScoped, decryptSecret, encryptScoped, encryptSecret } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { createBullConnection } from '../../lib/redis.js';
import { requireTenantId } from '../../tenancy/context.js';
import { enqueueTenantJob, tenantProcessor, type TenantJobData } from '../../tenancy/queue.js';
import { loadTenantSnapshot } from '../../tenancy/resolver.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { loadIntegration } from './integrations.js';
import { bindNotifyQueue, deliverNotification, type NotifyJob } from './notify.js';
import { devOutboxEnabled, pushDevOutbox, sendEmail, sendWhatsAppTemplate, type SendResult } from './providers.js';

/**
 * Asynchronous OTP / notification delivery (BullMQ). The OTP travels through Redis only as
 * AES-256-GCM ciphertext bound to the tenant, and job data is deleted on completion.
 * Every attempt is recorded in notification_logs WITHOUT the code.
 */
export const NOTIFICATIONS_QUEUE = 'notifications';
export const PLATFORM_MAIL_QUEUE = 'platform-mail';

interface OtpJob {
  otpRequestId: string;
  channel: 'WHATSAPP' | 'EMAIL';
  recipient: string;
  codeEnc: string;
  locale: string;
}

interface PlatformMailJob {
  to: string;
  subject: string;
  textEnc: string;
}

let notificationsQueue: Queue<TenantJobData<OtpJob | NotifyJob>> | undefined;
let platformMailQueue: Queue<PlatformMailJob> | undefined;

function queue() {
  notificationsQueue ??= new Queue<TenantJobData<OtpJob | NotifyJob>>(NOTIFICATIONS_QUEUE, { connection: createBullConnection() });
  return notificationsQueue;
}
bindNotifyQueue(() => queue() as Queue<TenantJobData<NotifyJob>>);
function mailQueue() {
  platformMailQueue ??= new Queue<PlatformMailJob>(PLATFORM_MAIL_QUEUE, { connection: createBullConnection() });
  return platformMailQueue;
}

interface WhatsAppPublic {
  phoneNumberId: string;
  templateLanguage?: string;
}
interface WhatsAppSecrets {
  accessToken: string;
}

/** Can an OTP be delivered on this channel right now? Checked before creating the OTP request. */
export async function otpChannelAvailable(channel: 'WHATSAPP' | 'EMAIL'): Promise<boolean> {
  if (devOutboxEnabled()) return true;
  if (channel === 'EMAIL') return Boolean(env().RESEND_API_KEY);
  const wa = await loadIntegration<WhatsAppPublic, WhatsAppSecrets>('WHATSAPP_CLOUD');
  return Boolean(wa?.secrets?.accessToken && wa.status !== 'DISABLED' && wa.status !== 'INVALID');
}

export async function enqueueOtpDelivery(input: { otpRequestId: string; sendCount: number; channel: 'WHATSAPP' | 'EMAIL'; recipient: string; code: string; locale: string }) {
  const codeEnc = encryptSecret(input.code, requireTenantId());
  await enqueueTenantJob(
    queue() as Queue<TenantJobData<OtpJob>>,
    'otp',
    { otpRequestId: input.otpRequestId, channel: input.channel, recipient: input.recipient, codeEnc, locale: input.locale },
    { jobId: `otp-${input.otpRequestId}-${input.sendCount}`, attempts: 3, backoff: { type: 'exponential', delay: 2_000 }, removeOnComplete: true, removeOnFail: { age: 86_400 } },
  );
}

export async function enqueuePlatformEmail(to: string, subject: string, text: string) {
  await mailQueue().add('mail', { to, subject, textEnc: encryptScoped(text, 'platform-mail') }, { attempts: 3, backoff: { type: 'exponential', delay: 2_000 }, removeOnComplete: true, removeOnFail: { age: 86_400 } });
}

async function deliverOtp(job: Job<TenantJobData<OtpJob>>): Promise<void> {
  const db = tenantDb();
  const tenantId = requireTenantId();
  const { otpRequestId, channel, recipient, codeEnc, locale } = job.data.payload;
  const otp = await db.otpRequest.findUnique({ where: { id: otpRequestId } });
  if (!otp || otp.consumedAt || otp.expiresAt < new Date()) return; // nothing useful to send any more
  const code = decryptSecret(codeEnc, tenantId);

  let result: SendResult;
  if (channel === 'WHATSAPP') {
    const wa = await loadIntegration<WhatsAppPublic, WhatsAppSecrets>('WHATSAPP_CLOUD');
    if (wa?.secrets?.accessToken && wa.status !== 'DISABLED') {
      const template = await db.notificationTemplate.findFirst({ where: { key: 'otp', channel: 'WHATSAPP', locale: { in: [locale, 'en'] }, isActive: true }, orderBy: { locale: locale === 'en' ? 'asc' : 'desc' } });
      result = await sendWhatsAppTemplate(
        { phoneNumberId: wa.publicConfig.phoneNumberId, accessToken: wa.secrets.accessToken },
        { to: recipient, templateName: template?.providerTemplateName ?? 'otp', language: wa.publicConfig.templateLanguage ?? 'en', bodyParams: [code], copyCodeButton: code },
      );
    } else if (devOutboxEnabled()) {
      result = await pushDevOutbox({ channel, to: recipient, text: `${code} is your verification code.`, at: new Date().toISOString(), tenantId });
    } else {
      result = { ok: false, error: 'WhatsApp is not configured for this cafe', retryable: false };
    }
  } else {
    const subject = 'Your verification code';
    const text = `${code} is your verification code. It expires in 5 minutes. If you did not request it, ignore this email.`;
    result = env().RESEND_API_KEY ? await sendEmail(recipient, subject, text) : devOutboxEnabled() ? await pushDevOutbox({ channel, to: recipient, text, at: new Date().toISOString(), tenantId }) : { ok: false, error: 'Email not configured', retryable: false };
  }

  const finalAttempt = !result.ok && (!result.retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1));
  await db.notificationLog.create({
    data: {
      tenantId,
      channel,
      recipient,
      templateKey: 'otp',
      providerMessageId: result.ok ? result.providerMessageId : null,
      status: result.ok ? 'SENT' : 'FAILED',
      attempt: job.attemptsMade + 1,
      error: result.ok ? null : result.error.slice(0, 1000),
      payload: { otpRequestId }, // never the code
    },
  });
  if (result.ok || finalAttempt) {
    await db.otpRequest.update({ where: { id: otpRequestId }, data: { deliveryStatus: result.ok ? 'SENT' : 'FAILED' } });
  }
  if (!result.ok) {
    logger.warn({ otpRequestId, channel, error: result.error }, 'OTP delivery failed');
    if (!result.retryable) throw new UnrecoverableError(result.error);
    throw new Error(result.error);
  }
}

async function deliverPlatformMail(job: Job<PlatformMailJob>): Promise<void> {
  const text = decryptScoped(job.data.textEnc, 'platform-mail');
  const result = env().RESEND_API_KEY
    ? await sendEmail(job.data.to, job.data.subject, text)
    : devOutboxEnabled()
      ? await pushDevOutbox({ channel: 'EMAIL', to: job.data.to, text, at: new Date().toISOString(), tenantId: null })
      : { ok: false as const, error: 'Email not configured', retryable: false };
  if (!result.ok) {
    logger.warn({ to: job.data.to, error: result.error }, 'platform email failed');
    if (!result.retryable) throw new UnrecoverableError(result.error);
    throw new Error(result.error);
  }
}

/** Start delivery workers. Returns a function that closes them (graceful shutdown / tests). */
export function startMessagingWorkers(): () => Promise<void> {
  // One queue, two job types: OTP codes and customer notifications.
  const w1 = new Worker<TenantJobData<OtpJob | NotifyJob>>(
    NOTIFICATIONS_QUEUE,
    tenantProcessor(loadTenantSnapshot, (job: Job<TenantJobData<OtpJob | NotifyJob>>) =>
      job.name === 'notify' ? deliverNotification(job as Job<TenantJobData<NotifyJob>>) : deliverOtp(job as Job<TenantJobData<OtpJob>>),
    ),
    { connection: createBullConnection(), concurrency: 10 },
  );
  const w2 = new Worker<PlatformMailJob>(PLATFORM_MAIL_QUEUE, deliverPlatformMail, { connection: createBullConnection(), concurrency: 5 });
  for (const w of [w1, w2]) w.on('failed', (job, err) => logger.warn({ queue: w.name, jobId: job?.id, err: err.message }, 'job failed'));
  return async () => {
    await Promise.all([w1.close(), w2.close()]);
  };
}

export async function closeMessagingQueues(): Promise<void> {
  await Promise.all([notificationsQueue?.close(), platformMailQueue?.close()]);
  notificationsQueue = undefined;
  platformMailQueue = undefined;
}

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { razorpayIntegrationSchema, whatsappIntegrationSchema } from '@gcs/validation';
import { Alert, Badge, Button, Card, Field, Input, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';

interface Integrations {
  whatsapp: { status: string; phoneNumberId?: string; businessAccountId?: string; templateLanguage?: string; accessToken?: string | null; appSecret?: string | null; webhookVerifyToken?: string | null; webhookUrl: string };
  razorpay: { status: string; keyId?: string; keySecret?: string | null; webhookSecret?: string | null; webhookUrl: string };
}

const tone = (s: string) => (s === 'ACTIVE' ? 'success' : s === 'INVALID' ? 'danger' : s === 'NOT_CONFIGURED' ? 'muted' : 'warning');
const errText = (e: unknown) => (e instanceof ApiClientError ? e.message : e ? 'Request failed' : null);

function useVerify(provider: 'whatsapp' | 'razorpay') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ ok: boolean; detail: string }>(`/api/v1/admin/integrations/${provider}/verify`),
    onSettled: () => qc.invalidateQueries({ queryKey: ['integrations'] }),
  });
}

function WhatsAppForm({ current }: { current: Integrations['whatsapp'] }) {
  const qc = useQueryClient();
  type V = z.input<typeof whatsappIntegrationSchema>;
  const { register, handleSubmit, formState } = useForm<V>({
    resolver: zodResolver(whatsappIntegrationSchema),
    defaultValues: { phoneNumberId: current.phoneNumberId ?? '', businessAccountId: current.businessAccountId ?? '', templateLanguage: current.templateLanguage ?? 'en' },
  });
  const save = useMutation({
    mutationFn: (v: V) => api.put('/api/v1/admin/integrations/whatsapp', { ...v, accessToken: v.accessToken || undefined, appSecret: v.appSecret || undefined, webhookVerifyToken: v.webhookVerifyToken || undefined }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['integrations'] }),
  });
  const verify = useVerify('whatsapp');
  const e = formState.errors;
  return (
    <Card className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">WhatsApp Business (Meta Cloud API)</h2>
        <Badge tone={tone(current.status)}>{current.status.replace('_', ' ').toLowerCase()}</Badge>
      </div>
      <p className="text-sm text-muted">Used for login codes, booking confirmations and reminders. Create an approved authentication template named “otp”.</p>
      <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone number ID" error={e.phoneNumberId?.message}>{(ids) => <Input {...ids} {...register('phoneNumberId')} />}</Field>
          <Field label="WhatsApp Business Account ID" error={e.businessAccountId?.message}>{(ids) => <Input {...ids} {...register('businessAccountId')} />}</Field>
        </div>
        <Field label="Permanent access token" hint={current.accessToken ? `Saved (${current.accessToken}). Leave blank to keep it.` : 'Stored encrypted; never shown again.'} error={e.accessToken?.message}>
          {(ids) => <Input {...ids} type="password" autoComplete="off" {...register('accessToken')} />}
        </Field>
        <p className="pt-2 text-sm font-medium">Delivery reports and STOP replies (optional)</p>
        <p className="text-sm text-muted">In your Meta app, subscribe the webhook to “messages” with this URL and verify token. You then see delivered/read status, and customers who reply STOP stop getting offers.</p>
        <Field label="Callback URL">{(ids) => <Input {...ids} readOnly value={current.webhookUrl} onFocus={(ev) => ev.currentTarget.select()} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Verify token" hint={current.webhookVerifyToken ? `Saved (${current.webhookVerifyToken}). Leave blank to keep it.` : 'Any random text (12+ characters); type the same in Meta.'} error={e.webhookVerifyToken?.message}>
            {(ids) => <Input {...ids} type="password" autoComplete="off" {...register('webhookVerifyToken')} />}
          </Field>
          <Field label="App secret" hint={current.appSecret ? `Saved (${current.appSecret}). Leave blank to keep it.` : 'Meta app → Settings → Basic. Used to check that reports come from Meta.'} error={e.appSecret?.message}>
            {(ids) => <Input {...ids} type="password" autoComplete="off" {...register('appSecret')} />}
          </Field>
        </div>
        {errText(save.error) && <Alert>{errText(save.error)}</Alert>}
        {verify.data && <Alert tone={verify.data.ok ? 'success' : 'danger'}>{verify.data.detail}</Alert>}
        <div className="flex gap-3">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button type="button" variant="glass" disabled={verify.isPending || current.status === 'NOT_CONFIGURED' && !save.isSuccess} onClick={() => verify.mutate()}>
            {verify.isPending ? 'Testing…' : 'Test connection'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function RazorpayForm({ current }: { current: Integrations['razorpay'] }) {
  const qc = useQueryClient();
  type V = z.input<typeof razorpayIntegrationSchema>;
  const { register, handleSubmit, formState } = useForm<V>({ resolver: zodResolver(razorpayIntegrationSchema), defaultValues: { keyId: current.keyId ?? '' } });
  const save = useMutation({
    mutationFn: (v: V) => api.put('/api/v1/admin/integrations/razorpay', { keyId: v.keyId, keySecret: v.keySecret || undefined, webhookSecret: v.webhookSecret || undefined }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['integrations'] }),
  });
  const verify = useVerify('razorpay');
  const e = formState.errors;
  return (
    <Card className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Razorpay</h2>
        <Badge tone={tone(current.status)}>{current.status.replace('_', ' ').toLowerCase()}</Badge>
      </div>
      <p className="text-sm text-muted">Customer payments settle directly into your own Razorpay account.</p>
      <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
        <Field label="Key ID" error={e.keyId?.message}>{(ids) => <Input {...ids} placeholder="rzp_live_…" {...register('keyId')} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Key secret" hint={current.keySecret ? `Saved (${current.keySecret})` : undefined} error={e.keySecret?.message}>
            {(ids) => <Input {...ids} type="password" autoComplete="off" {...register('keySecret')} />}
          </Field>
          <Field label="Webhook secret" hint={current.webhookSecret ? `Saved (${current.webhookSecret})` : undefined} error={e.webhookSecret?.message}>
            {(ids) => <Input {...ids} type="password" autoComplete="off" {...register('webhookSecret')} />}
          </Field>
        </div>
        <Field label="Webhook URL (add this in the Razorpay dashboard)">{(ids) => <Input {...ids} readOnly value={current.webhookUrl} onFocus={(ev) => ev.currentTarget.select()} />}</Field>
        {errText(save.error) && <Alert>{errText(save.error)}</Alert>}
        {verify.data && <Alert tone={verify.data.ok ? 'success' : 'danger'}>{verify.data.detail}</Alert>}
        <div className="flex gap-3">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          <Button type="button" variant="glass" disabled={verify.isPending} onClick={() => verify.mutate()}>{verify.isPending ? 'Testing…' : 'Test connection'}</Button>
        </div>
      </form>
    </Card>
  );
}

export function IntegrationsPage() {
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api.get<Integrations>('/api/v1/admin/integrations') });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  return (
    <section className="max-w-3xl space-y-6" aria-labelledby="int-title">
      <h1 id="int-title" className="text-2xl font-bold">Integrations</h1>
      <WhatsAppForm current={q.data.whatsapp} />
      <RazorpayForm current={q.data.razorpay} />
    </section>
  );
}

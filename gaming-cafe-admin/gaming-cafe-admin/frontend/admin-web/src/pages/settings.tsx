import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useForm, type FieldErrors } from 'react-hook-form';
import { tenantSettingsSchema, type TenantSettingsInput } from '@gcs/validation';
import type { z } from 'zod';
import { Alert, Button, Card, Checkbox, Field, Input, Select, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth } from '../context/auth.js';

type FormIn = z.input<typeof tenantSettingsSchema>;
type Settings = TenantSettingsInput & { slug: string; timezone: string; currency: string };

const err = (errors: FieldErrors<FormIn>, path: string): string | undefined => {
  const node = path.split('.').reduce<unknown>((acc, k) => (acc as Record<string, unknown> | undefined)?.[k], errors) as { message?: string } | undefined;
  return node?.message;
};

export function SettingsPage() {
  const { can } = useAuth();
  const editable = can('settings:manage');
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/api/v1/admin/settings') });
  const form = useForm<FormIn, unknown, TenantSettingsInput>({ resolver: zodResolver(tenantSettingsSchema) });
  const { register, handleSubmit, reset, formState } = form;
  const errors = formState.errors;

  useEffect(() => {
    if (query.data) reset(query.data);
  }, [query.data, reset]);

  const save = useMutation({
    mutationFn: (values: TenantSettingsInput) => api.put<Settings>('/api/v1/admin/settings', values),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      reset(data);
    },
  });

  if (query.isPending) return <Spinner />;
  if (query.error) return <Alert>{query.error.message}</Alert>;

  const num = (name: `booking.${keyof TenantSettingsInput['booking']}`, label: string, hint?: string) => (
    <Field label={label} hint={hint} error={err(errors, name)}>
      {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register(name, { valueAsNumber: true })} />}
    </Field>
  );

  return (
    <section className="max-w-3xl" aria-labelledby="settings-title">
      <h1 id="settings-title" className="text-2xl font-bold">Cafe settings</h1>
      <p className="mt-1 text-sm text-muted">
        {query.data.slug} · {query.data.timezone} · {query.data.currency}
      </p>
      {!editable && <Alert tone="info" className="mt-4">You can view these settings. Only the owner can change them.</Alert>}
      {save.isSuccess && !formState.isDirty && <Alert tone="success" className="mt-4">Settings saved. Your website is already using them.</Alert>}
      {save.error && <Alert className="mt-4">{save.error instanceof ApiClientError ? save.error.message : 'Could not save'}</Alert>}

      <form onSubmit={handleSubmit((v) => save.mutate(v))} className="mt-6 space-y-6" noValidate>
        <Card className="space-y-4 p-6">
          <h2 className="font-semibold">Business</h2>
          <Field label="Cafe name" error={err(errors, 'name')}>
            {(ids) => <Input {...ids} disabled={!editable} {...register('name')} />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Legal name" error={err(errors, 'legalName')}>
              {(ids) => <Input {...ids} disabled={!editable} {...register('legalName', { setValueAs: (v: string) => v || null })} />}
            </Field>
            <Field label="GSTIN" hint="Shown on tax invoices" error={err(errors, 'gstin')}>
              {(ids) => <Input {...ids} disabled={!editable} {...register('gstin', { setValueAs: (v: string) => v || null })} />}
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Default language" error={err(errors, 'defaultLocale')}>
              {(ids) => (
                <Select {...ids} disabled={!editable} {...register('defaultLocale')}>
                  <option value="en">English</option>
                  <option value="ta">தமிழ் (Tamil)</option>
                </Select>
              )}
            </Field>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Website languages</legend>
              <Checkbox label="English" value="en" disabled={!editable} {...register('supportedLocales')} />
              <Checkbox label="தமிழ் (Tamil)" value="ta" disabled={!editable} {...register('supportedLocales')} />
              {err(errors, 'supportedLocales') && <p className="text-xs text-danger">{err(errors, 'supportedLocales')}</p>}
            </fieldset>
          </div>
        </Card>

        <Card className="space-y-4 p-6">
          <h2 className="font-semibold">Booking rules</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Booking increment" error={err(errors, 'booking.slotIncrementMinutes')}>
              {(ids) => (
                <Select {...ids} disabled={!editable} {...register('booking.slotIncrementMinutes', { valueAsNumber: true })}>
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={60}>1 hour</option>
                </Select>
              )}
            </Field>
            {num('booking.holdMinutes', 'Payment hold (minutes)', 'Slot is reserved while the customer pays')}
            {num('booking.minBookingMinutes', 'Minimum booking (minutes)')}
            {num('booking.maxBookingMinutes', 'Maximum booking (minutes)')}
            {num('booking.maxAdvanceDays', 'Book up to (days ahead)')}
            {num('booking.advancePaymentPercent', 'Advance payment (%)', '100 = full prepayment, 0 = pay at the cafe')}
            {num('booking.cancellationCutoffMinutes', 'Free cancellation until (minutes before)')}
            {num('booking.cancellationRefundPercent', 'Refund on cancellation (%)')}
            {num('booking.graceMinutes', 'Late-arrival grace (minutes)')}
            {num('booking.maxExtensionMinutes', 'Max session extension (minutes)')}
          </div>
          <Checkbox label="Allow customers to extend sessions" disabled={!editable} {...register('booking.allowExtensions')} />
        </Card>

        <Card className="space-y-4 p-6">
          <h2 className="font-semibold">Loyalty points</h2>
          <p className="text-sm text-muted">Customers earn points on what they pay and can use them at checkout (up to half of a bill).</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Points earned per ₹100 paid" hint="0 turns earning off" error={err(errors, 'loyalty.pointsPer100')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('loyalty.pointsPer100', { valueAsNumber: true })} />}
            </Field>
            <Field label="Value of one point (₹)" error={err(errors, 'loyalty.pointValue')}>
              {(ids) => <Input {...ids} inputMode="decimal" disabled={!editable} {...register('loyalty.pointValue')} />}
            </Field>
          </div>
        </Card>

        <Card className="space-y-4 p-6">
          <h2 className="font-semibold">Counter, sessions and GST</h2>
          <p className="text-sm text-muted">Prices you set are GST-inclusive. These rates are used to show the tax on invoices. Without a GSTIN, bills are issued as a bill of supply with no tax shown.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="GST on gaming (%)" error={err(errors, 'operations.gamingGstRatePercent')}>
              {(ids) => (
                <Select {...ids} disabled={!editable} {...register('operations.gamingGstRatePercent', { valueAsNumber: true })}>
                  {[0, 5, 12, 18, 28, 40].map((r) => <option key={r} value={r}>{r}%</option>)}
                </Select>
              )}
            </Field>
            <Field label="Gaming SAC code" error={err(errors, 'operations.gamingSacCode')}>
              {(ids) => <Input {...ids} inputMode="numeric" disabled={!editable} {...register('operations.gamingSacCode')} />}
            </Field>
            <Field label="Food SAC code" error={err(errors, 'operations.foodSacCode')}>
              {(ids) => <Input {...ids} inputMode="numeric" disabled={!editable} {...register('operations.foodSacCode')} />}
            </Field>
            <Field label="Overtime grace (minutes)" hint="After this, overtime is billed in 15-minute blocks" error={err(errors, 'operations.overtimeGraceMinutes')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('operations.overtimeGraceMinutes', { valueAsNumber: true })} />}
            </Field>
            <Field label="Max pause per session (minutes)" error={err(errors, 'operations.maxPauseMinutes')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('operations.maxPauseMinutes', { valueAsNumber: true })} />}
            </Field>
            <Field label="Staff discount limit (%)" hint="Managers and owners are not limited" error={err(errors, 'operations.staffDiscountLimitPercent')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('operations.staffDiscountLimitPercent', { valueAsNumber: true })} />}
            </Field>
          </div>
          <Checkbox label="Allow staff to pause running sessions (paused time is added back)" disabled={!editable} {...register('operations.allowSessionPause')} />
          <Checkbox label="Mark bookings as no-show automatically when nobody checks in by the end of the grace period" disabled={!editable} {...register('operations.autoNoShow')} />
        </Card>

        <Card className="space-y-4 p-6">
          <h2 className="font-semibold">Referrals and birthdays</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Points for the customer who refers" hint="Given after the friend's first paid session" error={err(errors, 'growth.referralReferrerPoints')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('growth.referralReferrerPoints', { valueAsNumber: true })} />}
            </Field>
            <Field label="Points for the new customer" error={err(errors, 'growth.referralRefereePoints')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('growth.referralRefereePoints', { valueAsNumber: true })} />}
            </Field>
            <Field label="Birthday discount (%)" hint="0 turns birthday offers off. Sent on WhatsApp to customers who agreed to offers." error={err(errors, 'growth.birthdayOfferPercent')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('growth.birthdayOfferPercent', { valueAsNumber: true })} />}
            </Field>
            <Field label="Birthday code valid for (days)" error={err(errors, 'growth.birthdayOfferValidDays')}>
              {(ids) => <Input {...ids} type="number" inputMode="numeric" disabled={!editable} {...register('growth.birthdayOfferValidDays', { valueAsNumber: true })} />}
            </Field>
          </div>
        </Card>

        {editable && (
          <div className="flex gap-3">
            <Button type="submit" disabled={save.isPending || !formState.isDirty}>
              {save.isPending ? 'Saving…' : 'Save changes'}
            </Button>
            <Button type="button" variant="ghost" disabled={!formState.isDirty} onClick={() => reset(query.data)}>
              Discard
            </Button>
          </div>
        )}
      </form>
    </section>
  );
}

import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { branchSchema, DAYS } from '@gcs/validation';
import { Checkbox, Field, Input } from '@gcs/ui';
import { useAuth } from '../context/auth.js';
import { ActiveBadge, fieldError, ResourcePage, SaveBar } from '../components/kit.js';
import { TimeSelect } from '../components/admin-ui.js';
import type { BranchRow } from '../types.js';

type V = z.input<typeof branchSchema>;
const DAY_LABEL: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

function BranchForm({ initial, save, saving, error }: { initial: BranchRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const defaultHours = Object.fromEntries(DAYS.map((d) => [d, [{ open: '10:00', close: '23:00' }]]));
  const { register, handleSubmit, formState, watch, setValue } = useForm<V>({
    resolver: zodResolver(branchSchema),
    defaultValues: initial ? { ...initial, openingHours: initial.openingHours as V['openingHours'] } : { name: '', slug: '', addressLine1: '', city: 'Chennai', state: 'Tamil Nadu', postalCode: '', openingHours: defaultHours, isActive: true, sortOrder: 0 },
  });
  const e = formState.errors;
  const hours = watch('openingHours') as Record<string, Array<{ open: string; close: string }>>;
  const nullable = { setValueAs: (v: string) => (v === '' ? null : v) };
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Branch name" error={e.name?.message}>{(ids) => <Input {...ids} {...register('name')} />}</Field>
        <Field label="URL name" hint="Used in links, e.g. anna-nagar" error={e.slug?.message}>{(ids) => <Input {...ids} {...register('slug')} />}</Field>
      </div>
      <Field label="Address" error={e.addressLine1?.message}>{(ids) => <Input {...ids} {...register('addressLine1')} />}</Field>
      <Field label="Address line 2 (optional)">{(ids) => <Input {...ids} {...register('addressLine2', nullable)} />}</Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="City" error={e.city?.message}>{(ids) => <Input {...ids} {...register('city')} />}</Field>
        <Field label="State" error={e.state?.message}>{(ids) => <Input {...ids} {...register('state')} />}</Field>
        <Field label="PIN code" error={e.postalCode?.message}>{(ids) => <Input {...ids} inputMode="numeric" {...register('postalCode')} />}</Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Phone" error={fieldError(e, 'phone')}>{(ids) => <Input {...ids} type="tel" {...register('phone', nullable)} />}</Field>
        <Field label="WhatsApp" error={fieldError(e, 'whatsapp')}>{(ids) => <Input {...ids} type="tel" {...register('whatsapp', nullable)} />}</Field>
        <Field label="Email" error={fieldError(e, 'email')}>{(ids) => <Input {...ids} type="email" {...register('email', nullable)} />}</Field>
        <Field label="GSTIN (if different)" error={fieldError(e, 'gstin')}>{(ids) => <Input {...ids} {...register('gstin', nullable)} />}</Field>
        <Field label="UPI ID for counter payments" hint="Shown as an exact-amount UPI QR at the POS, e.g. cafe@okaxis" error={fieldError(e, 'upiVpa')}>{(ids) => <Input {...ids} autoComplete="off" {...register('upiVpa', nullable)} />}</Field>
      </div>
      <Field label="Google Maps link" error={fieldError(e, 'googleMapsUrl')}>{(ids) => <Input {...ids} type="url" {...register('googleMapsUrl', nullable)} />}</Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Opening hours</legend>
        <p className="text-xs text-muted">Customers can only book inside these hours; times outside show as “Closed” on the website.</p>
        {DAYS.map((d) => {
          const slot = hours?.[d]?.[0];
          return (
            <div key={d} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line/60 px-3 py-2.5 text-sm">
              <div className="flex w-32 shrink-0 items-center gap-3 whitespace-nowrap">
                <span className="w-9 font-medium">{DAY_LABEL[d]}</span>
                <Checkbox label="Open" checked={Boolean(slot)} onChange={(ev) => setValue(`openingHours.${d}`, ev.target.checked ? [{ open: '10:00', close: '23:00' }] : [], { shouldDirty: true })} />
              </div>
              {slot ? (
                <div className="grid grid-cols-[3.5rem_auto] items-center gap-x-2 gap-y-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-muted">Opens</span>
                  <TimeSelect label={`${DAY_LABEL[d]} opens`} step={30} value={slot.open} onChange={(t) => setValue(`openingHours.${d}.0.open`, t, { shouldDirty: true })} />
                  <span className="text-xs font-medium uppercase tracking-wide text-muted">Closes</span>
                  <TimeSelect label={`${DAY_LABEL[d]} closes`} step={30} value={slot.close} onChange={(t) => setValue(`openingHours.${d}.0.close`, t, { shouldDirty: true })} />
                </div>
              ) : (
                <span className="text-muted">Closed all day</span>
              )}
            </div>
          );
        })}
      </fieldset>
      <Checkbox label="Branch is open for bookings" {...register('isActive')} />
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

export function BranchesPage() {
  const { can } = useAuth();
  return (
    <ResourcePage<BranchRow>
      title="Branches"
      description="Locations shown on your website. Each branch has its own stations and opening hours."
      endpoint="/branches"
      canManage={can('settings:manage')}
      newLabel="Add branch"
      columns={[
        { header: 'Branch', cell: (b) => <><p className="font-medium">{b.name}</p><p className="text-xs text-muted">{b.addressLine1}, {b.city}</p></> },
        { header: 'Phone', cell: (b) => b.phone ?? '—' },
        { header: 'Status', cell: (b) => <ActiveBadge active={b.isActive} /> },
      ]}
      renderForm={(p) => <BranchForm {...p} />}
    />
  );
}

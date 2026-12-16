import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { formatINR } from '@gcs/shared';
import { Field, Input, Textarea } from '@gcs/ui';
import { useAuth } from '../context/auth.js';
import { api } from '../services/api.js';
import { useToast } from '../components/admin-ui.js';
import { apiFieldErrors, errText, ResourcePage, SaveBar } from '../components/kit.js';
import { MembersList } from './growth-admin.js';

/**
 * Game pass (Events → Game pass): a prepaid block of play hours, e.g. "GTA 6 Game pass: 10 hours for ₹1000, or ₹799
 * with the pass key". It is stored as a membership plan marked as a game pass, so buying it (online, wallet or at the
 * counter) and using its hours on bookings work exactly like membership hours: a 1-hour booking leaves 9 hours.
 */
interface PassRow {
  id: string;
  name: string;
  description: string | null;
  price: string;
  durationDays: number;
  includedHours: string;
  passKey: string | null;
  passKeyPrice: string | null;
  terms: string | null;
  benefits: string[];
  isActive: boolean;
  /** false = hidden from the customer website (can still be sold at the counter) */
  showOnSite: boolean;
  sortOrder: number;
}

/** The full save body for a pass row, so one setting can be changed from the list. */
const rowBody = (p: PassRow, patch: Partial<PassRow> = {}) => {
  const v = { ...p, ...patch };
  return {
    name: v.name, description: v.description, price: v.price, passKey: v.passKey, passKeyPrice: v.passKey ? v.passKeyPrice : null,
    includedHours: Number(v.includedHours), durationDays: v.durationDays, terms: v.terms, isActive: v.isActive, showOnSite: v.showOnSite,
    isGamePass: true, discountPercent: 0, benefits: v.benefits ?? [], sortOrder: v.sortOrder,
  };
};

/** Show / Hide switch on each row: puts the pass on the customer website or takes it off. */
function SiteSwitch({ pass, disabled }: { pass: PassRow; disabled: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: (show: boolean) => api.put(`/api/v1/admin/membership-plans/${pass.id}`, rowBody(pass, { showOnSite: show })),
    onSuccess: (_r, show) => {
      void qc.invalidateQueries({ queryKey: ['/membership-plans'] });
      toast({ title: show ? `“${pass.name}” is on the customer site` : `“${pass.name}” is hidden from the customer site`, tone: 'success' });
    },
    onError: (e) => toast({ title: 'Could not change it', body: errText(e) ?? undefined, tone: 'danger', ms: 9000 }),
  });
  const on = pass.showOnSite !== false;
  return (
    <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`Show ${pass.name} on the customer site`}
        className={`gp-site-sw${on ? ' is-on' : ''}`}
        disabled={disabled || m.isPending}
        onClick={() => m.mutate(!on)}
      >
        <span className="gp-site-knob" aria-hidden />
        {on ? 'Showing' : 'Hidden'}
      </button>
    </span>
  );
}

const DEFAULT_RULES = [
  'The pass gives 10 hours of play and is valid for 30 days from the day you buy it.',
  'Hours are used when you book: a 1-hour booking takes 1 hour off your pass (10 → 9 hours left).',
  'Buy the pass and use its hours at the cafe counter: tell the staff to use your pass hours when you book.',
  'Cancelling a booking in time puts its hours back on your pass.',
  'Hours not used within 30 days expire. The pass cannot be refunded or moved to another person.',
  'One pass key for everyone: tell the staff the key when you buy to get the lower price.',
].join('\n');

function GamePassForm({ initial, save, saving, error }: { initial: PassRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const { register, handleSubmit } = useForm({
    defaultValues: initial
      ? { name: initial.name, description: initial.description ?? '', price: initial.price, passKey: initial.passKey ?? '', passKeyPrice: initial.passKeyPrice ?? '', includedHours: initial.includedHours, durationDays: initial.durationDays, terms: initial.terms ?? '', isActive: initial.isActive, showOnSite: initial.showOnSite !== false ? 'yes' : 'no' }
      : { name: 'GTA 6 Game pass', description: '10 hours of play for GTA 6 lovers.', price: '1000', passKey: 'GTA799', passKeyPrice: '799', includedHours: '10', durationDays: 30, terms: DEFAULT_RULES, isActive: true, showOnSite: 'yes' },
  });
  const fe = apiFieldErrors(error);
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={handleSubmit((v) =>
        save({
          name: v.name,
          description: v.description,
          price: String(v.price),
          passKey: v.passKey.trim() || null,
          passKeyPrice: v.passKey.trim() && String(v.passKeyPrice).trim() ? String(v.passKeyPrice) : null,
          includedHours: Number(v.includedHours),
          durationDays: Number(v.durationDays),
          terms: v.terms,
          isActive: v.isActive,
          showOnSite: v.showOnSite === 'yes',
          isGamePass: true,
          discountPercent: 0,
          benefits: initial?.benefits ?? [],
          sortOrder: initial?.sortOrder ?? 0,
        }),
      )}
    >
      <Field label="Pass name" hint="Put the game in the name, e.g. GTA 6 Game pass" error={fe.name}>{(ids) => <Input {...ids} {...register('name')} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Play hours" error={fe.includedHours}>{(ids) => <Input {...ids} type="number" min={0.5} step="0.5" {...register('includedHours')} />}</Field>
        <Field label="Valid for (days)" error={fe.durationDays}>{(ids) => <Input {...ids} type="number" min={1} {...register('durationDays')} />}</Field>
        <Field label="Normal price (₹)" error={fe.price}>{(ids) => <Input {...ids} inputMode="decimal" {...register('price')} />}</Field>
        <Field label="Pass key" hint="One key for every customer. Leave empty for no key." error={fe.passKey}>{(ids) => <Input {...ids} maxLength={40} autoCapitalize="characters" {...register('passKey')} />}</Field>
        <Field label="Price with pass key (₹)" error={fe.passKeyPrice}>{(ids) => <Input {...ids} inputMode="decimal" {...register('passKeyPrice')} />}</Field>
      </div>
      <Field label="Short description" error={fe.description}>{(ids) => <Textarea {...ids} rows={2} {...register('description')} />}</Field>
      <Field label="Rules and regulations" hint="One rule per line. Customers see these on the offer." error={fe.terms}>{(ids) => <Textarea {...ids} rows={7} {...register('terms')} />}</Field>
      <fieldset className="gp-site-pick">
        <legend>Show this pass on the customer website?</legend>
        <label><input type="radio" value="yes" {...register('showOnSite')} /> Yes, show it as an offer</label>
        <label><input type="radio" value="no" {...register('showOnSite')} /> No, hide it (you can still sell it at the counter)</label>
      </fieldset>
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

export function GamePassPage() {
  const { can } = useAuth();
  const manage = can('pricing:manage');
  return (
    <>
      <ResourcePage<PassRow>
        title="Game pass"
        description="Prepaid play hours. The customer website only shows the offer; you sell the pass and take the money at the counter (Customers → their card → Sell a membership or game pass). In New booking, tick “Use game pass hours” and the booked time comes off the pass."
        endpoint="/membership-plans"
        params={{ kind: 'pass' }}
        canManage={manage}
        newLabel="Add game pass"
        columns={[
          { header: 'Pass', cell: (p) => <p className="font-medium">{p.name}</p> },
          { header: 'Hours', cell: (p) => `${Number(p.includedHours)} h · ${p.durationDays} days` },
          { header: 'Price', cell: (p) => (p.passKeyPrice ? <><span className="line-through opacity-60">{formatINR(p.price)}</span> <strong>{formatINR(p.passKeyPrice)}</strong> with key</> : formatINR(p.price)) },
          { header: 'Pass key', cell: (p) => (p.passKey ? <code className="font-bold">{p.passKey}</code> : '-') },
          { header: 'Customer site', cell: (p) => (p.isActive ? <SiteSwitch pass={p} disabled={!manage} /> : <span className="opacity-60">Archived</span>) },
        ]}
        renderForm={(props) => <GamePassForm {...props} />}
      />
      {can('customer:view') && <MembersList kind="pass" />}
    </>
  );
}

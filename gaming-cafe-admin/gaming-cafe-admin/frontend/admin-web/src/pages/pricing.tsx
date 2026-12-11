import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { formatINR } from '@gcs/shared';
import { CONSOLE_TYPES } from '@gcs/types';
import { holidaySchema, pricingRuleSchema } from '@gcs/validation';
import { Badge, Checkbox, Field, Input, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { fieldError, ResourcePage, SaveBar } from '../components/kit.js';
import { TimeSelect, minutesTo12h } from '../components/admin-ui.js';
import { PriceListEditor } from '../components/price-list-editor.js';
import { useBranches } from './stations.js';
import { CONSOLE_LABEL, hhmmToMinutes, minutesToHhmm, type StationRow } from '../types.js';

interface RuleRow { id: string; name: string; branchId: string | null; stationId: string | null; consoleType: string | null; dayType: string; startMinute: number; endMinute: number; minPlayers: number | null; maxPlayers: number | null; pricePerHour: string; extraPlayerPerHour: string | null; priority: number; validFrom: string | null; validTo: string | null; isActive: boolean; branch: { name: string } | null; station: { name: string } | null }
interface HolidayRow { id: string; date: string; name: string; branchId: string | null; branch: { name: string } | null }
type RuleV = z.input<typeof pricingRuleSchema>;

const useStations = () => useQuery({ queryKey: ['stations-all'], queryFn: () => api.get<StationRow[]>('/api/v1/admin/stations?pageSize=100') });

function RuleForm({ initial, save, saving, error }: { initial: RuleRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const branches = useBranches();
  const stations = useStations();
  const [start, setStart] = useState(minutesToHhmm(initial?.startMinute ?? 0));
  const [end, setEnd] = useState(minutesToHhmm(initial?.endMinute ?? 1440).replace('24:00', '23:59'));
  const { register, handleSubmit, formState } = useForm<RuleV>({
    resolver: zodResolver(pricingRuleSchema),
    defaultValues: initial ? { ...initial, dayType: initial.dayType as RuleV['dayType'], consoleType: initial.consoleType as RuleV['consoleType'] } : { name: '', dayType: 'ANY', startMinute: 0, endMinute: 1440, pricePerHour: '', priority: 10, isActive: true },
  });
  const e = formState.errors;
  const nullable = { setValueAs: (v: string) => (v === '' ? null : v) };
  const nullableNum = { setValueAs: (v: string) => (v === '' ? null : Number(v)) };
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        void handleSubmit((v) => save({ ...v, startMinute: hhmmToMinutes(start), endMinute: end === '23:59' ? 1440 : hhmmToMinutes(end) }))(ev);
      }}
      className="space-y-4"
      noValidate
    >
      <Field label="Rule name" error={e.name?.message}>{(ids) => <Input {...ids} placeholder="Weekend evenings — PS5" {...register('name')} />}</Field>
      <p className="rule-sec">When</p>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Days">{(ids) => <Select {...ids} {...register('dayType')}><option value="ANY">Every day</option><option value="WEEKDAY">Weekdays (Mon–Fri)</option><option value="WEEKEND">Weekends</option><option value="HOLIDAY">Holidays</option></Select>}</Field></div>
        <Field label="From">{(ids) => <TimeSelect ids={ids} label="From" value={start} onChange={setStart} fill />}</Field>
        <Field label="Until" hint="11:59 PM = end of day" error={fieldError(e, 'endMinute')}>{(ids) => <TimeSelect ids={ids} label="Until" value={end} onChange={setEnd} fill />}</Field>
      </div>
      <p className="rule-sec">Which setups</p>
      <div className="grid items-start gap-4 sm:grid-cols-3">
        <Field label="Console">{(ids) => <Select {...ids} {...register('consoleType', nullable)}><option value="">Any console</option>{CONSOLE_TYPES.map((c) => <option key={c} value={c}>{CONSOLE_LABEL[c]}</option>)}</Select>}</Field>
        <Field label="Branch">{(ids) => <Select {...ids} {...register('branchId', nullable)}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        <Field label="Station">{(ids) => <Select {...ids} {...register('stationId', nullable)}><option value="">All stations</option>{stations.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
      </div>
      <p className="rule-sec">Price</p>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label="Price per hour (₹)" error={e.pricePerHour?.message}>{(ids) => <Input {...ids} inputMode="decimal" {...register('pricePerHour')} />}</Field>
        <Field label="Extra per player / hr (₹)" hint="Charged above the min players" error={fieldError(e, 'extraPlayerPerHour')}>{(ids) => <Input {...ids} inputMode="decimal" {...register('extraPlayerPerHour', nullable)} />}</Field>
      </div>
      <p className="rule-sec">Players &amp; priority</p>
      <div className="grid items-start gap-4 sm:grid-cols-3">
        <Field label="Min players" error={fieldError(e, 'minPlayers')}>{(ids) => <Input {...ids} type="number" {...register('minPlayers', nullableNum)} />}</Field>
        <Field label="Max players" error={fieldError(e, 'maxPlayers')}>{(ids) => <Input {...ids} type="number" {...register('maxPlayers', nullableNum)} />}</Field>
        <Field label="Priority" hint="Higher wins when rules overlap" error={e.priority?.message}>{(ids) => <Input {...ids} type="number" {...register('priority', { valueAsNumber: true })} />}</Field>
      </div>
      <Checkbox label="Active" {...register('isActive')} />
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

function HolidayForm({ initial, save, saving, error }: { initial: HolidayRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const branches = useBranches();
  const { register, handleSubmit, formState } = useForm<z.input<typeof holidaySchema>>({
    resolver: zodResolver(holidaySchema),
    defaultValues: initial ? { ...initial, date: initial.date.slice(0, 10) } : { date: '', name: '' },
  });
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <Field label="Date" error={formState.errors.date?.message}>{(ids) => <Input {...ids} type="date" {...register('date')} />}</Field>
      <Field label="Name" error={formState.errors.name?.message}>{(ids) => <Input {...ids} placeholder="Pongal" {...register('name')} />}</Field>
      <Field label="Branch">{(ids) => <Select {...ids} {...register('branchId', { setValueAs: (v: string) => (v === '' ? null : v) })}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

const DAY: Record<string, string> = { ANY: 'Every day', WEEKDAY: 'Weekdays', WEEKEND: 'Weekends', HOLIDAY: 'Holidays' };

export function PricingPage() {
  const { can } = useAuth();
  const manage = can('pricing:manage');
  return (
    <div className="pr-dark space-y-8">
      <PriceListEditor canManage={manage} />
      {/* The old hourly rules are kept (not deleted) but no longer decide what customers pay. */}
      <details className="ple-old">
        <summary>Old hourly pricing rules and holidays <span>not used for billing now</span></summary>
        <div className="space-y-10 pt-6">
      <ResourcePage<RuleRow>
        title="Hourly rules"
        description="Not used for billing now: every booking is charged from the price list above. Kept in case you switch back."
        endpoint="/pricing-rules"
        canManage={manage}
        archivable={false}
        newLabel="Add rule"
        columns={[
          { header: 'Rule', cell: (r) => <><p className="font-medium">{r.name}</p><p className="text-xs text-muted">{[r.consoleType && CONSOLE_LABEL[r.consoleType], r.branch?.name, r.station?.name].filter(Boolean).join(' · ') || 'All stations'}</p></> },
          { header: 'When', cell: (r) => `${DAY[r.dayType]} ${minutesTo12h(r.startMinute)} – ${r.endMinute === 1440 ? 'midnight' : minutesTo12h(r.endMinute)}` },
          { header: 'Price / hr', cell: (r) => `${formatINR(r.pricePerHour)}${r.extraPlayerPerHour ? ` +${formatINR(r.extraPlayerPerHour)}/player` : ''}` },
          { header: 'Priority', cell: (r) => r.priority },
          { header: '', cell: (r) => !r.isActive && <Badge>off</Badge> },
        ]}
        renderForm={(p) => <RuleForm {...p} />}
      />
      <ResourcePage<HolidayRow>
        title="Holidays"
        description="Holiday pricing rules apply on these dates."
        endpoint="/holidays"
        canManage={manage}
        archivable={false}
        newLabel="Add holiday"
        columns={[
          { header: 'Date', cell: (h) => new Date(h.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) },
          { header: 'Name', cell: (h) => h.name },
          { header: 'Branch', cell: (h) => h.branch?.name ?? 'All' },
        ]}
        renderForm={(p) => <HolidayForm {...p} />}
      />
        </div>
      </details>
    </div>
  );
}

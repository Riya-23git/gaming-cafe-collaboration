import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { formatINR } from '@gcs/shared';
import { CONSOLE_TYPES } from '@gcs/types';
import { holidaySchema, pricingRuleSchema } from '@gcs/validation';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { errText, fieldError, ResourcePage, SaveBar } from '../components/kit.js';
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
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Days">{(ids) => <Select {...ids} {...register('dayType')}><option value="ANY">Every day</option><option value="WEEKDAY">Weekdays (Mon–Fri)</option><option value="WEEKEND">Weekends</option><option value="HOLIDAY">Holidays</option></Select>}</Field>
        <Field label="From">{(ids) => <Input {...ids} type="time" step={900} value={start} onChange={(ev) => setStart(ev.target.value)} />}</Field>
        <Field label="Until" hint="23:59 = end of day" error={fieldError(e, 'endMinute')}>{(ids) => <Input {...ids} type="time" step={900} value={end} onChange={(ev) => setEnd(ev.target.value)} />}</Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Console">{(ids) => <Select {...ids} {...register('consoleType', nullable)}><option value="">Any console</option>{CONSOLE_TYPES.map((c) => <option key={c} value={c}>{CONSOLE_LABEL[c]}</option>)}</Select>}</Field>
        <Field label="Branch">{(ids) => <Select {...ids} {...register('branchId', nullable)}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        <Field label="Station">{(ids) => <Select {...ids} {...register('stationId', nullable)}><option value="">All stations</option>{stations.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Price per hour (₹)" error={e.pricePerHour?.message}>{(ids) => <Input {...ids} inputMode="decimal" {...register('pricePerHour')} />}</Field>
        <Field label="Extra per player / hr (₹)" hint="Charged above the min players" error={fieldError(e, 'extraPlayerPerHour')}>{(ids) => <Input {...ids} inputMode="decimal" {...register('extraPlayerPerHour', nullable)} />}</Field>
        <Field label="Priority" hint="Higher wins when rules overlap" error={e.priority?.message}>{(ids) => <Input {...ids} type="number" {...register('priority', { valueAsNumber: true })} />}</Field>
        <Field label="Min players" error={fieldError(e, 'minPlayers')}>{(ids) => <Input {...ids} type="number" {...register('minPlayers', nullableNum)} />}</Field>
        <Field label="Max players" error={fieldError(e, 'maxPlayers')}>{(ids) => <Input {...ids} type="number" {...register('maxPlayers', nullableNum)} />}</Field>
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

interface Quote { subtotal: string; segments: Array<{ from: string; to: string; minutes: number; hourlyRate: string; ruleName: string; amount: string }> }

function PricePreview() {
  const stations = useStations();
  const [form, setForm] = useState({ stationId: '', date: new Date().toISOString().slice(0, 10), start: '18:00', duration: 60, players: 1 });
  const quote = useMutation({ mutationFn: () => api.post<Quote>('/api/v1/admin/pricing/preview', { stationId: form.stationId, date: form.date, startMinute: hhmmToMinutes(form.start), durationMinutes: form.duration, players: form.players }) });
  return (
    <Card className="p-5">
      <h2 className="font-semibold">Price check</h2>
      <p className="text-sm text-muted">See exactly what a customer would pay with your current rules.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-5">
        <Select aria-label="Station" value={form.stationId} onChange={(e) => setForm({ ...form, stationId: e.target.value })}><option value="">Station…</option>{stations.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        <Input aria-label="Date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <Input aria-label="Start time" type="time" step={900} value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
        <Select aria-label="Duration" value={form.duration} onChange={(e) => setForm({ ...form, duration: Number(e.target.value) })}>{[30, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{m} min</option>)}</Select>
        <Select aria-label="Players" value={form.players} onChange={(e) => setForm({ ...form, players: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((p) => <option key={p} value={p}>{p} player{p > 1 ? 's' : ''}</option>)}</Select>
      </div>
      <Button className="mt-3" variant="glass" disabled={!form.stationId || quote.isPending} onClick={() => quote.mutate()}>Calculate</Button>
      {errText(quote.error) && <Alert className="mt-3">{errText(quote.error)}</Alert>}
      {quote.data && (
        <div className="mt-4">
          <p className="font-stat text-3xl">{formatINR(quote.data.subtotal)}</p>
          <ul className="mt-2 space-y-1 text-sm text-muted">
            {quote.data.segments.map((s) => (
              <li key={s.from}>{new Date(s.from).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}–{new Date(s.to).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} · {s.ruleName} · {formatINR(s.hourlyRate)}/hr · {formatINR(s.amount)}</li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

const DAY: Record<string, string> = { ANY: 'Every day', WEEKDAY: 'Weekdays', WEEKEND: 'Weekends', HOLIDAY: 'Holidays' };

export function PricingPage() {
  const { can } = useAuth();
  const manage = can('pricing:manage');
  return (
    <div className="space-y-10">
      <PricePreview />
      <ResourcePage<RuleRow>
        title="Pricing rules"
        description="Without a matching rule a station uses its own hourly price. The highest-priority matching rule wins."
        endpoint="/pricing-rules"
        canManage={manage}
        archivable={false}
        newLabel="Add rule"
        columns={[
          { header: 'Rule', cell: (r) => <><p className="font-medium">{r.name}</p><p className="text-xs text-muted">{[r.consoleType && CONSOLE_LABEL[r.consoleType], r.branch?.name, r.station?.name].filter(Boolean).join(' · ') || 'All stations'}</p></> },
          { header: 'When', cell: (r) => `${DAY[r.dayType]} ${minutesToHhmm(r.startMinute)}–${r.endMinute === 1440 ? '24:00' : minutesToHhmm(r.endMinute)}` },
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
  );
}

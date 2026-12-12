import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { formatINR, setupSlotMinutes } from '@gcs/shared';
import { CONSOLE_TYPES } from '@gcs/types';
import { stationSchema } from '@gcs/validation';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { MultiImageUpload, VideoUpload } from '../components/image-upload.js';
import { errText, ResourcePage, SaveBar } from '../components/kit.js';
import { SETUP_TYPE_LABEL, type BranchRow, type StationRow } from '../types.js';
import { SetupCard } from '../components/setup-card.js';
import { clearBookingDraft, readBookingDraft, saveBookingDraft } from '../components/booking-draft.js';
import { availabilityBadge, freeHours, type DaySchedule } from '../components/slot-seats.js';
import { localDate } from '../components/admin-ui.js';
import { useLiveQueries } from '../services/live.js';

type V = z.input<typeof stationSchema>;

export function useBranches() {
  return useQuery({ queryKey: ['branches-all'], queryFn: () => api.get<BranchRow[]>('/api/v1/admin/branches?pageSize=100') });
}

function StationForm({ initial, save, saving, error }: { initial: StationRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const branches = useBranches();
  const { register, handleSubmit, formState, control } = useForm<V>({
    resolver: zodResolver(stationSchema),
    defaultValues: initial
      ? { ...initial, consoleType: initial.consoleType as V['consoleType'], screenSizeInches: initial.screenSizeInches ? Number(initial.screenSizeInches) : null, specifications: { ...(initial.specifications ?? {}), slotMinutes: String(setupSlotMinutes(initial)) } }
      : { branchId: '', name: '', code: '', consoleType: 'PS5', maxPlayers: 4, controllerCount: 2, basePricePerHour: '', features: [], images: [], isActive: true, sortOrder: 0, description: null, specifications: { slotMinutes: '60' } },
  });
  const e = formState.errors;
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Branch" error={e.branchId?.message}>
          {(ids) => (
            <Select {...ids} {...register('branchId')}>
              <option value="">Choose…</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Setup type" error={e.consoleType?.message}>
          {(ids) => <Select {...ids} {...register('consoleType')}>{CONSOLE_TYPES.map((c) => <option key={c} value={c}>{SETUP_TYPE_LABEL[c]}</option>)}</Select>}
        </Field>
        <Field label="Setup name" error={e.name?.message}>{(ids) => <Input {...ids} placeholder="Setup 1" {...register('name')} />}</Field>
        <Field label="Code" hint="Short label on the floor map" error={e.code?.message}>{(ids) => <Input {...ids} placeholder="PS5-01" {...register('code')} />}</Field>
        <Field label="Price per hour (₹)" error={e.basePricePerHour?.message}>{(ids) => <Input {...ids} inputMode="decimal" {...register('basePricePerHour')} />}</Field>
        <Field label="Console / hardware" error={e.consoleGeneration?.message}>{(ids) => <Input {...ids} placeholder="PlayStation 5" {...register('consoleGeneration')} />}</Field>
        <Field label="Screen size (inches)" error={e.screenSizeInches?.message}>{(ids) => <Input {...ids} type="number" step="0.1" {...register('screenSizeInches', { setValueAs: (v: string) => (v === '' ? null : Number(v)) })} />}</Field>
        <Field label="Screen type" error={e.screenType?.message}>{(ids) => <Input {...ids} placeholder="4K HDR 120Hz" {...register('screenType')} />}</Field>
        <Field label="Max players" error={e.maxPlayers?.message}>{(ids) => <Input {...ids} type="number" {...register('maxPlayers', { valueAsNumber: true })} />}</Field>
        <Field label="Controllers" error={e.controllerCount?.message}>{(ids) => <Input {...ids} type="number" {...register('controllerCount', { valueAsNumber: true })} />}</Field>
        <Field label="Slot length" hint="How the booking slots of this setup are split">
          {(ids) => (
            <Select {...ids} {...register('specifications.slotMinutes')}>
              <option value="30">30 minutes</option>
              <option value="60">1 hour</option>
            </Select>
          )}
        </Field>
      </div>
      <Field label="Setup description" hint="Optional. Shown to customers on the booking page." error={e.description?.message}>
        {(ids) => <Textarea {...ids} rows={3} maxLength={1000} placeholder="e.g. 55-inch 4K TV, 2 DualSense controllers, recliner seats" {...register('description', { setValueAs: (v: string) => (v?.trim() ? v : null) })} />}
      </Field>
      <Controller
        control={control}
        name="features"
        render={({ field }) => (
          <Field label="Features" hint="Comma separated, e.g. 4K, Dolby Atmos, Racing wheel">
            {(ids) => <Input {...ids} defaultValue={(field.value ?? []).join(', ')} onBlur={(ev) => field.onChange(ev.target.value.split(',').map((s) => s.trim()).filter(Boolean))} />}
          </Field>
        )}
      />
      <Controller control={control} name="images" render={({ field }) => <MultiImageUpload purpose="station" value={field.value ?? []} onChange={field.onChange} />} />
      {e.images && <p role="alert" className="text-xs text-danger">{e.images.message ?? 'One of the photos is invalid'}</p>}
      <Controller control={control} name="videoUrl" render={({ field }) => <VideoUpload purpose="station" label="Station clip" value={field.value} onChange={field.onChange} />} />
      {e.videoUrl && <p role="alert" className="text-xs text-danger">{e.videoUrl.message}</p>}
      <Controller
        control={control}
        name="isActive"
        render={({ field }) => (
          <Field label="Setup status" hint="Inactive setups are hidden from customers and take no new bookings. Their past bookings stay.">
            {(ids) => (
              <Select {...ids} value={field.value === false ? 'false' : 'true'} onChange={(ev) => field.onChange(ev.target.value === 'true')}>
                <option value="true">Active</option>
                <option value="false">Inactive</option>
              </Select>
            )}
          </Field>
        )}
      />
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

function MaintenanceDialog({ station, onClose }: { station: StationRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const history = useQuery({ queryKey: ['maint', station.id], queryFn: () => api.get<Array<{ id: string; reason: string; startsAt: string; resolvedAt: string | null }>>(`/api/v1/admin/stations/${station.id}/maintenance`) });
  const act = useMutation({
    mutationFn: () => (station.status === 'MAINTENANCE' ? api.post(`/api/v1/admin/stations/${station.id}/maintenance/resolve`) : api.post(`/api/v1/admin/stations/${station.id}/maintenance`, { reason })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['/stations'] });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title={`Maintenance — ${station.name}`}>
      <div className="space-y-4">
        {station.status === 'MAINTENANCE' ? (
          <p className="text-sm">This station is blocked for bookings. Mark it fixed to make it available again.</p>
        ) : (
          <Field label="What's wrong?">{(ids) => <Textarea {...ids} value={reason} onChange={(ev) => setReason(ev.target.value)} />}</Field>
        )}
        {errText(act.error) && <Alert>{errText(act.error)}</Alert>}
        <Button variant={station.status === 'MAINTENANCE' ? 'primary' : 'danger'} disabled={act.isPending || (station.status !== 'MAINTENANCE' && reason.trim().length < 3)} onClick={() => act.mutate()}>
          {station.status === 'MAINTENANCE' ? 'Mark as fixed' : 'Start maintenance'}
        </Button>
        <div>
          <h3 className="text-sm font-semibold">History</h3>
          <ul className="mt-2 space-y-1 text-sm text-muted">
            {history.data?.length === 0 && <li>No maintenance recorded.</li>}
            {history.data?.map((h) => <li key={h.id}>{new Date(h.startsAt).toLocaleDateString('en-IN')} — {h.reason} {h.resolvedAt ? '(resolved)' : '(open)'}</li>)}
          </ul>
        </div>
      </div>
    </Modal>
  );
}

export function StationsPage() {
  const { can } = useAuth();
  const branches = useBranches();
  const [branchId, setBranchId] = useState('');
  const [maint, setMaint] = useState<StationRow | null>(null);
  const navigate = useNavigate();
  // New booking, step 2: Bookings sends the chosen customer here (?book=1) to pick a setup.
  const [search, setSearch] = useSearchParams();
  const draft = search.get('book') === '1' ? readBookingDraft() : null;
  // Availability for one day (default today): the same schedule and rule the customer website uses.
  const today = localDate();
  const [day, setDay] = useState(() => (draft?.date && draft.date >= today ? draft.date : today));
  const sched = useQuery({ queryKey: ['desk-schedule', day], queryFn: () => api.get<DaySchedule>(`/api/v1/public/schedule?date=${day}`), enabled: /^\d{4}-\d{2}-\d{2}$/.test(day), refetchInterval: 30_000, retry: false });
  useLiveQueries(['booking', 'session', 'floor'], [['desk-schedule', day]]);
  const dayLabel = day === today ? 'today' : new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const bookIt = (setupId: string) => { if (draft) { saveBookingDraft({ customer: draft.customer, setupId, date: day }); navigate('/bookings?new=1'); } };
  const cancelBooking = () => { clearBookingDraft(); const n = new URLSearchParams(search); n.delete('book'); setSearch(n, { replace: true }); };
  return (
    <>
      <ResourcePage<StationRow>
        title="Setup management"
        endpoint="/stations"
        params={{ branchId }}
        canManage={can('station:manage')}
        newLabel="Add setup"
        inactiveLabel="Show inactive"
        renderList={(rows, { loading, edit }) => (
          <div className="setup-wrap">
            {draft && (
              <div className="setup-book-banner" role="status">
                <span className="setup-book-step">Step 2 of 6 · Setup</span>
                <p>New booking for <strong>{draft.customer.name}</strong> · {draft.customer.phone}. Choose a setup to continue to date &amp; time.</p>
                <button type="button" onClick={cancelBooking}>Cancel booking</button>
              </div>
            )}
            <div className="setup-grid-head">
              <h2>All gaming setups</h2>
              <label className="setup-day">
                <span>Availability for</span>
                <input type="date" min={today} value={day} onChange={(e) => { if (e.target.value && e.target.value >= today) setDay(e.target.value); }} aria-label="Availability date" />
              </label>
              {rows && <span className="setup-count">{rows.length} {rows.length === 1 ? 'setup' : 'setups'}</span>}
            </div>
            {loading ? (
              <div className="setup-grid" aria-busy="true">{Array.from({ length: 3 }, (_, i) => <div key={i} className="setup-card is-skel" />)}</div>
            ) : !rows?.length ? (
              <p className="setup-empty">No setups yet. Use “Add setup” to create Setup 1.</p>
            ) : (
              <div className="setup-grid">
                {rows.map((s) => {
                  const free = s.isActive ? freeHours(sched.data, s.id) : -1;
                  const badge = sched.isError ? { text: 'Could not check', tone: '' as const } : availabilityBadge(free);
                  const full = free !== null && free <= 0;
                  return (
                  <SetupCard
                    key={s.id}
                    setup={s}
                    availability={{ ...badge, text: `${badge.text} · ${dayLabel}`, title: full ? `No free 1-hour slot on ${dayLabel}. Pick another date or setup.` : undefined }}
                    branchName={branches.data && branches.data.length > 1 ? s.branch.name : undefined}
                    actions={
                      <>
                        {draft && s.isActive && s.status === 'ACTIVE' && (full
                          ? <button type="button" className="is-primary" disabled title="No free slot on this date">{free === 0 ? 'Fully booked' : 'Not available'}</button>
                          : <button type="button" className="is-primary" onClick={() => bookIt(s.id)}>Book this setup ›</button>)}
                        <button type="button" onClick={() => navigate(`/bookings?setup=${s.id}`)}>{s.isActive ? 'View bookings' : 'View history'}</button>
                        {edit && <button type="button" onClick={() => edit(s)}>Edit</button>}
                        {can('station:manage') && s.isActive && <button type="button" className="is-soft" onClick={() => setMaint(s)}>{s.status === 'MAINTENANCE' ? 'Mark fixed' : 'Maintenance'}</button>}
                      </>
                    }
                  />
                  );
                })}
              </div>
            )}
          </div>
        )}
        filters={
          <Select aria-label="Filter by branch" className="max-w-xs" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        }
        columns={[
          { header: 'Setup', cell: (s) => <div className="flex items-center gap-3"><img src={s.images[0] ?? `${import.meta.env.BASE_URL}images/default-station.webp`} alt="" className="h-10 w-14 rounded object-cover" /><div><p className="font-medium">{s.name}</p><p className="text-xs text-muted">{s.code} · {s.branch.name}{s.videoUrl ? ' · ▶ video' : ''}</p></div></div> },
          { header: 'Type', cell: (s) => SETUP_TYPE_LABEL[s.consoleType] ?? s.consoleType },
          { header: 'Players', cell: (s) => s.maxPlayers },
          { header: 'Price / hr', cell: (s) => formatINR(s.basePricePerHour) },
          { header: 'Status', cell: (s) => !s.isActive ? <Badge>Inactive</Badge> : s.status === 'ACTIVE' ? <Badge tone="success">Active</Badge> : <Badge tone="warning">{s.status === 'MAINTENANCE' ? 'Maintenance' : 'Offline'}</Badge> },
          {
            header: '',
            className: 'text-right',
            cell: (s) => (
              <div className="flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="glass" onClick={(ev) => { ev.stopPropagation(); navigate(`/bookings?setup=${s.id}`); }}>View bookings</Button>
                {can('station:manage') && s.isActive && <Button size="sm" variant="ghost" onClick={(ev) => { ev.stopPropagation(); setMaint(s); }}>{s.status === 'MAINTENANCE' ? 'Mark fixed' : 'Maintenance'}</Button>}
              </div>
            ),
          },
        ]}
        renderForm={(p) => <StationForm {...p} />}
      />
      {maint && <MaintenanceDialog station={maint} onClose={() => setMaint(null)} />}
    </>
  );
}

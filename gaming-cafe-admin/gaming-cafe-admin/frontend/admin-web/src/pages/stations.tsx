import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { formatINR } from '@gcs/shared';
import { CONSOLE_TYPES } from '@gcs/types';
import { stationSchema } from '@gcs/validation';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { MultiImageUpload, VideoUpload } from '../components/image-upload.js';
import { errText, ResourcePage, SaveBar } from '../components/kit.js';
import { CONSOLE_LABEL, type BranchRow, type StationRow } from '../types.js';

type V = z.input<typeof stationSchema>;

export function useBranches() {
  return useQuery({ queryKey: ['branches-all'], queryFn: () => api.get<BranchRow[]>('/api/v1/admin/branches?pageSize=100') });
}

function StationForm({ initial, save, saving, error }: { initial: StationRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const branches = useBranches();
  const { register, handleSubmit, formState, control } = useForm<V>({
    resolver: zodResolver(stationSchema),
    defaultValues: initial
      ? { ...initial, consoleType: initial.consoleType as V['consoleType'], screenSizeInches: initial.screenSizeInches ? Number(initial.screenSizeInches) : null }
      : { branchId: '', name: '', code: '', consoleType: 'PS5', maxPlayers: 4, controllerCount: 2, basePricePerHour: '', features: [], images: [], isActive: true, sortOrder: 0 },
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
        <Field label="Console" error={e.consoleType?.message}>
          {(ids) => <Select {...ids} {...register('consoleType')}>{CONSOLE_TYPES.map((c) => <option key={c} value={c}>{CONSOLE_LABEL[c]}</option>)}</Select>}
        </Field>
        <Field label="Station name" error={e.name?.message}>{(ids) => <Input {...ids} placeholder="PS5 Bay 1" {...register('name')} />}</Field>
        <Field label="Code" hint="Short label on the floor map" error={e.code?.message}>{(ids) => <Input {...ids} placeholder="PS5-01" {...register('code')} />}</Field>
        <Field label="Hourly price (₹)" error={e.basePricePerHour?.message}>{(ids) => <Input {...ids} inputMode="decimal" {...register('basePricePerHour')} />}</Field>
        <Field label="Console / hardware" error={e.consoleGeneration?.message}>{(ids) => <Input {...ids} placeholder="PlayStation 5" {...register('consoleGeneration')} />}</Field>
        <Field label="Screen size (inches)" error={e.screenSizeInches?.message}>{(ids) => <Input {...ids} type="number" step="0.1" {...register('screenSizeInches', { setValueAs: (v: string) => (v === '' ? null : Number(v)) })} />}</Field>
        <Field label="Screen type" error={e.screenType?.message}>{(ids) => <Input {...ids} placeholder="4K HDR 120Hz" {...register('screenType')} />}</Field>
        <Field label="Max players" error={e.maxPlayers?.message}>{(ids) => <Input {...ids} type="number" {...register('maxPlayers', { valueAsNumber: true })} />}</Field>
        <Field label="Controllers" error={e.controllerCount?.message}>{(ids) => <Input {...ids} type="number" {...register('controllerCount', { valueAsNumber: true })} />}</Field>
      </div>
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
      <Checkbox label="Bookable (shown on the website)" {...register('isActive')} />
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
  return (
    <>
      <ResourcePage<StationRow>
        title="Gaming stations"
        endpoint="/stations"
        params={{ branchId }}
        canManage={can('station:manage')}
        newLabel="Add station"
        filters={
          <Select aria-label="Filter by branch" className="max-w-xs" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        }
        columns={[
          { header: 'Station', cell: (s) => <div className="flex items-center gap-3">{s.images[0] ? <img src={s.images[0]} alt="" className="h-10 w-14 rounded object-cover" /> : <div className="h-10 w-14 rounded bg-elevated" />}<div><p className="font-medium">{s.name}</p><p className="text-xs text-muted">{s.code} · {s.branch.name}{s.videoUrl ? ' · ▶ video' : ''}</p></div></div> },
          { header: 'Console', cell: (s) => CONSOLE_LABEL[s.consoleType] },
          { header: 'Players', cell: (s) => s.maxPlayers },
          { header: 'Price / hr', cell: (s) => formatINR(s.basePricePerHour) },
          { header: 'Status', cell: (s) => !s.isActive ? <Badge>archived</Badge> : <Badge tone={s.status === 'ACTIVE' ? 'success' : 'warning'}>{s.status.toLowerCase()}</Badge> },
          {
            header: '',
            className: 'text-right',
            cell: (s) => can('station:manage') && s.isActive ? (
              <Button size="sm" variant="ghost" onClick={(ev) => { ev.stopPropagation(); setMaint(s); }}>{s.status === 'MAINTENANCE' ? 'Mark fixed' : 'Maintenance'}</Button>
            ) : null,
          },
        ]}
        renderForm={(p) => <StationForm {...p} />}
      />
      {maint && <MaintenanceDialog station={maint} onClose={() => setMaint(null)} />}
    </>
  );
}

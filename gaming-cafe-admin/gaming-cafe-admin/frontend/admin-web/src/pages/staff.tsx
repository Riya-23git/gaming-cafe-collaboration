import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { ROLE_PERMISSIONS, type Permission } from '@gcs/shared';
import { staffCreateSchema } from '@gcs/validation';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth, useProfile } from '../context/auth.js';
import { DataTable, errText, PageHeader, SaveBar } from '../components/kit.js';
import { useBranches } from './stations.js';

interface StaffRow { id: string; name: string | null; phone: string; role: 'OWNER' | 'MANAGER' | 'STAFF'; employeeCode: string | null; recoveryEmail: string | null; allBranches: boolean; branchIds: string[]; permissions: { grant?: string[]; revoke?: string[] }; isActive: boolean; totpEnabled: boolean; username: string | null; hasPassword: boolean; lastLoginAt: string | null; activeSessions: number }
type V = z.input<typeof staffCreateSchema>;

function StaffForm({ initial, onDone }: { initial: StaffRow | null; onDone: () => void }) {
  const me = useProfile();
  const branches = useBranches();
  const perms = useQuery({ queryKey: ['perms'], queryFn: () => api.get<Permission[]>('/api/v1/admin/permissions') });
  const { register, handleSubmit, formState, watch, setValue } = useForm<V>({
    resolver: zodResolver(initial ? staffCreateSchema.omit({ phone: true }) : staffCreateSchema) as never,
    defaultValues: initial
      ? { name: initial.name ?? '', role: initial.role, employeeCode: initial.employeeCode, recoveryEmail: initial.recoveryEmail, allBranches: initial.allBranches, branchIds: initial.branchIds, permissions: { grant: initial.permissions.grant ?? [], revoke: initial.permissions.revoke ?? [] } }
      : { name: '', phone: '', role: 'STAFF', allBranches: true, branchIds: [], permissions: { grant: [], revoke: [] } },
  });
  const [cred, setCred] = useState({ username: '', password: '' });
  // New member: create, then set their sign-in in the same step (the API keeps credentials on a separate route).
  const save = useMutation({
    mutationFn: async (v: V) => {
      if (initial) return api.put(`/api/v1/admin/staff/${initial.id}`, v);
      const created = await api.post<StaffRow>('/api/v1/admin/staff', v);
      if (cred.username.trim() || cred.password) await api.put(`/api/v1/admin/staff/${created.id}/credentials`, { ...(cred.username.trim() ? { username: cred.username.trim() } : {}), ...(cred.password ? { password: cred.password } : {}) });
      return created;
    },
    onSuccess: onDone,
  });
  const role = watch('role') ?? 'STAFF';
  const grant = watch('permissions.grant') ?? [];
  const revoke = watch('permissions.revoke') ?? [];
  const defaults = ROLE_PERMISSIONS[role];
  const toggle = (p: Permission, on: boolean) => {
    const isDefault = defaults.includes(p);
    setValue('permissions.grant', grant.filter((x) => x !== p).concat(on && !isDefault ? [p] : []), { shouldDirty: true });
    setValue('permissions.revoke', revoke.filter((x) => x !== p).concat(!on && isDefault ? [p] : []), { shouldDirty: true });
  };
  const e = formState.errors;
  return (
    <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={e.name?.message}>{(ids) => <Input {...ids} {...register('name')} />}</Field>
        {!initial && <Field label="Mobile number" hint="Contact number (not used for sign-in)" error={e.phone?.message}>{(ids) => <Input {...ids} type="tel" {...register('phone')} />}</Field>}
        {!initial && <Field label="Username" hint="For the admin sign-in">{(ids) => <Input {...ids} autoComplete="off" autoCapitalize="none" spellCheck={false} value={cred.username} onChange={(ev) => setCred((c) => ({ ...c, username: ev.target.value }))} />}</Field>}
        {!initial && <Field label="Password" hint="At least 8 characters">{(ids) => <Input {...ids} type="password" autoComplete="new-password" value={cred.password} onChange={(ev) => setCred((c) => ({ ...c, password: ev.target.value }))} />}</Field>}
        <Field label="Role">{(ids) => <Select {...ids} {...register('role')}>{me.role === 'OWNER' && <option value="OWNER">Owner</option>}<option value="MANAGER">Manager</option><option value="STAFF">Staff</option></Select>}</Field>
        <Field label="Employee code">{(ids) => <Input {...ids} {...register('employeeCode')} />}</Field>
        <Field label="Recovery email" error={e.recoveryEmail?.message}>{(ids) => <Input {...ids} type="email" {...register('recoveryEmail', { setValueAs: (v: string) => (v === '' ? null : v) })} />}</Field>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Branch access</legend>
        <Checkbox label="All branches" {...register('allBranches')} />
        {!watch('allBranches') && <div className="grid grid-cols-2 gap-2">{branches.data?.map((b) => <Checkbox key={b.id} label={b.name} value={b.id} {...register('branchIds')} />)}</div>}
      </fieldset>
      {role !== 'OWNER' && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Permissions <span className="font-normal text-muted">(role defaults; tick or untick to customise)</span></legend>
          <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto text-sm">
            {perms.data?.map((p) => {
              const on = (defaults.includes(p) && !revoke.includes(p)) || grant.includes(p);
              return <Checkbox key={p} label={<span className={on !== defaults.includes(p) ? 'text-brand-2' : ''}>{p}</span>} checked={on} onChange={(ev) => toggle(p, ev.target.checked)} />;
            })}
          </div>
        </fieldset>
      )}
      <SaveBar saving={save.isPending} error={save.error} invalid={Object.keys(formState.errors).length > 0} label={initial ? 'Save' : 'Add staff member'} />
    </form>
  );
}

/** Admin sign-in for an existing member: change the username and/or set a new password (signs them out elsewhere). */
function SignInForm({ staff, onDone }: { staff: StaffRow; onDone: () => void }) {
  const me = useProfile();
  const [username, setUsername] = useState(staff.username ?? '');
  const [password, setPassword] = useState('');
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api.put<StaffRow>(`/api/v1/admin/staff/${staff.id}/credentials`, {
        ...(username.trim() && username.trim().toLowerCase() !== staff.username ? { username: username.trim() } : {}),
        ...(password ? { password } : {}),
      }),
    onSuccess: () => {
      setPassword('');
      setSaved(true);
      onDone();
    },
  });
  if (staff.role === 'OWNER' && me.role !== 'OWNER') return null;
  const changed = (username.trim() !== '' && username.trim().toLowerCase() !== staff.username) || password !== '';
  return (
    <form
      className="mt-6 space-y-4 border-t border-line pt-5"
      onSubmit={(ev) => { ev.preventDefault(); setSaved(false); if (changed) save.mutate(); }}
      noValidate
    >
      <div>
        <h3 className="text-sm font-semibold">Admin sign-in</h3>
        <p className="text-xs text-muted">
          {staff.hasPassword ? 'Username and password are set.' : 'No password yet: this member cannot sign in until you set one.'}
          {' '}A new password signs them out on other devices.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Username">{(ids) => <Input {...ids} autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(ev) => setUsername(ev.target.value)} />}</Field>
        <Field label={staff.hasPassword ? 'New password' : 'Password'} hint="At least 8 characters">{(ids) => <Input {...ids} type="password" autoComplete="new-password" value={password} onChange={(ev) => setPassword(ev.target.value)} />}</Field>
      </div>
      {errText(save.error) && <Alert>{errText(save.error)}</Alert>}
      {saved && !save.error && <Alert tone="success">Sign-in details saved.</Alert>}
      <Button type="submit" variant="ghost" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : 'Save sign-in'}</Button>
    </form>
  );
}

export function StaffPage() {
  const { can } = useAuth();
  const me = useProfile();
  const qc = useQueryClient();
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<StaffRow | 'new' | null>(null);
  const list = useQuery({ queryKey: ['staff', showInactive], queryFn: () => api.get<StaffRow[]>(`/api/v1/admin/staff${showInactive ? '?includeInactive=true' : ''}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['staff'] });
  const toggleActive = useMutation({ mutationFn: (s: StaffRow) => api.put(`/api/v1/admin/staff/${s.id}`, { isActive: !s.isActive }), onSuccess: refresh });
  const revoke = useMutation({ mutationFn: (s: StaffRow) => api.post(`/api/v1/admin/staff/${s.id}/revoke-sessions`), onSuccess: refresh });
  if (!can('staff:manage')) return <p className="text-muted">Only the owner can manage staff.</p>;
  return (
    <section aria-label="Staff">
      <PageHeader title="Staff" description="Everyone signs in with their own username and password. Open a member to set or reset them. Removing access signs them out everywhere immediately." actions={<Button onClick={() => setEditing('new')}>Add staff</Button>} />
      <Checkbox className="mb-4" label="Show deactivated" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
      {errText(toggleActive.error ?? revoke.error) && <Alert className="mb-4">{errText(toggleActive.error ?? revoke.error)}</Alert>}
      <DataTable<StaffRow>
        rows={list.data}
        loading={list.isPending}
        onRowClick={(s) => setEditing(s)}
        columns={[
          { header: 'Name', cell: (s) => <><p className="font-medium">{s.name ?? '—'} {s.id === me.staffId && <span className="text-xs text-muted">(you)</span>}</p><p className="text-xs text-muted">{s.phone}</p></> },
          { header: 'Role', cell: (s) => <Badge tone={s.role === 'OWNER' ? 'brand' : 'muted'}>{s.role.toLowerCase()}</Badge> },
          { header: 'Username', cell: (s) => (s.username ? <span className="font-mono text-sm">{s.username}</span> : <span className="text-muted">—</span>) },
          { header: 'Password', cell: (s) => (s.hasPassword ? <Badge tone="success">set</Badge> : <Badge tone="warning">not set</Badge>) },
          { header: '2FA', cell: (s) => (s.totpEnabled ? <Badge tone="success">on</Badge> : '—') },
          { header: 'Last sign-in', cell: (s) => (s.lastLoginAt ? new Date(s.lastLoginAt).toLocaleString('en-IN') : 'Never') },
          { header: 'Status', cell: (s) => <Badge tone={s.isActive ? 'success' : 'muted'}>{s.isActive ? 'active' : 'deactivated'}</Badge> },
          {
            header: '',
            className: 'text-right',
            cell: (s) => s.id !== me.staffId && (
              <div className="flex justify-end gap-2" onClick={(ev) => ev.stopPropagation()}>
                {s.activeSessions > 0 && <Button size="sm" variant="ghost" onClick={() => revoke.mutate(s)}>Sign out ({s.activeSessions})</Button>}
                <Button size="sm" variant="ghost" onClick={() => toggleActive.mutate(s)}>{s.isActive ? 'Deactivate' : 'Reactivate'}</Button>
              </div>
            ),
          },
        ]}
      />
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add staff member' : 'Edit staff member'}>
        {editing !== null && (
          <div className="max-h-[75vh] overflow-y-auto pr-1">
            <StaffForm initial={editing === 'new' ? null : editing} onDone={() => { setEditing(null); refresh(); }} />
            {editing !== 'new' && <SignInForm key={editing.id} staff={editing} onDone={refresh} />}
          </div>
        )}
      </Modal>
    </section>
  );
}

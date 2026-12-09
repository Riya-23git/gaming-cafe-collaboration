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
import { DataTable, errText, Loading, PageHeader, SaveBar } from '../components/kit.js';
import { fmtDate, fmtDateTime, fmtMinutes, fmtTime, METHOD_LABEL, MOBILE_INPUT, mobileDigits, money, ROLE_LABEL, StatCard, useConfirm, TimeSelect, to12h } from '../components/admin-ui.js';
import { useBranches } from './stations.js';

interface StaffRow { id: string; name: string | null; phone: string; role: 'OWNER' | 'MANAGER' | 'RECEPTIONIST' | 'GAMING_STAFF' | 'STAFF'; employeeCode: string | null; salary: string | null; joiningDate: string | null; shiftStartTime: string | null; recoveryEmail: string | null; allBranches: boolean; branchIds: string[]; permissions: { grant?: string[]; revoke?: string[] }; isActive: boolean; totpEnabled: boolean; username: string | null; hasPassword: boolean; lastLoginAt: string | null; activeSessions: number }
type V = z.input<typeof staffCreateSchema>;
const blankToNull = (v: string) => (v === '' ? null : v);
interface Activity {
  actions: Array<{ id: string; action: string; entityType: string; entityId: string | null; createdAt: string }>;
  collections: { count: number; amount: string; byMethod: Array<{ method: string; count: number; amount: string }>; recent: Array<{ id: string; method: string; amount: string; capturedAt: string; bookingId: string | null; reference: string | null }> };
  refundsInitiated: number;
  attendance: Array<{ date: string; status: string; clockInAt: string | null; clockOutAt: string | null; lateMinutes: number; workedMinutes: number }>;
}

function StaffForm({ initial, onDone }: { initial: StaffRow | null; onDone: () => void }) {
  const me = useProfile();
  const branches = useBranches();
  const perms = useQuery({ queryKey: ['perms'], queryFn: () => api.get<Permission[]>('/api/v1/admin/permissions') });
  const { register, handleSubmit, formState, watch, setValue } = useForm<V>({
    resolver: zodResolver(initial ? staffCreateSchema.omit({ phone: true }) : staffCreateSchema) as never,
    defaultValues: initial
      ? { name: initial.name ?? '', role: initial.role, employeeCode: initial.employeeCode, recoveryEmail: initial.recoveryEmail, salary: initial.salary, joiningDate: initial.joiningDate, shiftStartTime: initial.shiftStartTime, allBranches: initial.allBranches, branchIds: initial.branchIds, permissions: { grant: initial.permissions.grant ?? [], revoke: initial.permissions.revoke ?? [] } }
      : { name: '', phone: '', role: 'RECEPTIONIST', allBranches: true, branchIds: [], permissions: { grant: [], revoke: [] } },
  });
  const [cred, setCred] = useState({ username: '', password: '' });
  // New member: create, then set their sign-in in the same step (the API keeps credentials on a separate route).
  const save = useMutation({
    mutationFn: async (v: V) => {
      if (initial) return api.put(`/api/v1/admin/staff/${initial.id}`, v);
      const created = await api.post<StaffRow>('/api/v1/admin/staff', v);
      await api.put(`/api/v1/admin/staff/${created.id}/credentials`, { ...(cred.username.trim() ? { username: cred.username.trim() } : {}), ...(cred.password ? { password: cred.password } : {}) });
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
  // A new member needs a name, a mobile number and a sign-in (username + password) before "Add staff member" works.
  const nameVal = (watch('name') ?? '').trim();
  const phoneVal = (watch('phone') ?? '').replace(/[\s()-]/g, '');
  const userVal = cred.username.trim();
  const missing = initial
    ? null
    : nameVal.length < 2
      ? 'Enter the name (at least 2 letters).'
      : !/^(\+?91|0)?[6-9]\d{9}$/.test(phoneVal)
        ? 'Enter a valid 10-digit mobile number.'
        : !/^[a-zA-Z0-9._-]{3,60}$/.test(userVal)
          ? 'Enter a username (at least 3 characters: letters, numbers, dot, dash or underscore).'
          : cred.password.length < 8
            ? 'Enter a password (at least 8 characters).'
            : null;
  return (
    <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={initial ? 'Name' : 'Name *'} error={e.name?.message}>{(ids) => <Input {...ids} {...register('name')} />}</Field>
        {!initial && <Field label="Mobile number *" hint="10-digit contact number (not used for sign-in)" error={e.phone?.message}>{(ids) => { const reg = register('phone'); return <Input {...ids} {...MOBILE_INPUT} {...reg} onChange={(ev) => { ev.target.value = mobileDigits(ev.target.value); void reg.onChange(ev); }} />; }}</Field>}
        {!initial && <Field label="Username *" hint="For the admin sign-in: at least 3 characters">{(ids) => <Input {...ids} autoComplete="off" autoCapitalize="none" spellCheck={false} value={cred.username} onChange={(ev) => setCred((c) => ({ ...c, username: ev.target.value }))} />}</Field>}
        {!initial && <Field label="Password *" hint="At least 8 characters">{(ids) => <Input {...ids} type="password" autoComplete="new-password" value={cred.password} onChange={(ev) => setCred((c) => ({ ...c, password: ev.target.value }))} />}</Field>}
        <Field label="Role" hint={ROLE_HINT[role]}>{(ids) => <Select {...ids} {...register('role')}>{me.role === 'OWNER' && <option value="OWNER">{ROLE_LABEL.OWNER}</option>}{(['MANAGER', 'RECEPTIONIST', 'GAMING_STAFF', 'STAFF'] as const).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</Select>}</Field>
        <Field label="Employee code">{(ids) => <Input {...ids} {...register('employeeCode')} />}</Field>
        <Field label="Email" hint="Also used for password recovery" error={e.recoveryEmail?.message}>{(ids) => <Input {...ids} type="email" {...register('recoveryEmail', { setValueAs: blankToNull })} />}</Field>
        <Field label="Joining date" error={e.joiningDate?.message}>{(ids) => <Input {...ids} type="date" {...register('joiningDate', { setValueAs: blankToNull })} />}</Field>
        <Field label="Shift starts at" hint="Check-ins after this (plus the grace period) are marked late" error={e.shiftStartTime?.message}>{(ids) => <TimeSelect ids={ids} label="Shift starts at" allowEmpty step={5} value={watch('shiftStartTime')} onChange={(t) => setValue('shiftStartTime', t || null, { shouldDirty: true })} />}</Field>
        <Field label="Monthly salary (₹)" hint="Optional; visible only to staff managers" error={e.salary?.message}>{(ids) => <Input {...ids} inputMode="decimal" {...register('salary', { setValueAs: blankToNull })} />}</Field>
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
      <SaveBar saving={save.isPending} error={save.error} invalid={Object.keys(formState.errors).length > 0} label={initial ? 'Save' : 'Add staff member'} disabled={Boolean(missing)} hint={missing ?? undefined} />
    </form>
  );
}

const ROLE_HINT: Record<string, string> = {
  OWNER: 'Full access, including staff, settings and billing',
  MANAGER: 'Runs the café: bookings, payments, refunds, reports, attendance',
  RECEPTIONIST: 'Front desk: bookings, customers, payment collection, own shift',
  GAMING_STAFF: 'Floor: start, extend and end sessions; view bookings',
  STAFF: 'Counter: bookings, sessions, POS and own shift',
};

/** Last 30 days of what this member did: actions, money collected, attendance. */
function StaffActivity({ staff }: { staff: StaffRow }) {
  const q = useQuery({ queryKey: ['staff-activity', staff.id], queryFn: () => api.get<Activity>(`/api/v1/admin/staff/${staff.id}/activity`) });
  if (q.isPending) return <Loading />;
  if (q.error) return <Alert>{errText(q.error)}</Alert>;
  const a = q.data;
  const present = a.attendance.filter((d) => d.status !== 'ABSENT' && d.status !== 'LEAVE');
  const late = a.attendance.filter((d) => d.lateMinutes > 0).length;
  const worked = a.attendance.reduce((n, d) => n + d.workedMinutes, 0);
  return (
    <div className="stf-act space-y-5">
      <div className="cust-dlg-stats grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatCard label="Collected" value={money(a.collections.amount)} hint={`${a.collections.count} payments · 30 days`} />
        <StatCard label="Days present" value={present.length} hint={`${late} late`} />
        <StatCard label="Hours worked" value={fmtMinutes(worked)} hint="Last 30 days" />
        <StatCard label="Refunds started" value={a.refundsInitiated} hint="Last 30 days" />
      </div>
      {a.collections.byMethod.length > 0 && <p className="stf-act-methods">{a.collections.byMethod.map((m) => `${METHOD_LABEL[m.method] ?? m.method}: ${money(m.amount)} (${m.count})`).join(' · ')}</p>}
      <div>
        <h3 className="stf-act-title">Attendance</h3>
        <DataTable rows={a.attendance.slice(0, 10).map((d) => ({ ...d, id: d.date }))} empty="No attendance in the last 30 days." columns={[
          { header: 'Date', cell: (d) => fmtDate(d.date) },
          { header: 'Status', cell: (d) => <Badge tone={d.status === 'ABSENT' ? 'danger' : d.lateMinutes > 0 ? 'warning' : 'success'}>{d.lateMinutes > 0 ? `late ${d.lateMinutes}m` : d.status.toLowerCase().replace('_', ' ')}</Badge> },
          { header: 'In', cell: (d) => fmtTime(d.clockInAt) },
          { header: 'Out', cell: (d) => fmtTime(d.clockOutAt) },
          { header: 'Worked', cell: (d) => (d.workedMinutes ? fmtMinutes(d.workedMinutes) : '—') },
        ]} />
      </div>
      <div>
        <h3 className="stf-act-title">Recent collections</h3>
        <DataTable rows={a.collections.recent} empty="No payments collected in the last 30 days." columns={[
          { header: 'When', cell: (p) => fmtDateTime(p.capturedAt) },
          { header: 'For', cell: (p) => p.reference ?? '—' },
          { header: 'Method', cell: (p) => METHOD_LABEL[p.method] ?? p.method },
          { header: 'Amount', cell: (p) => money(p.amount), className: 'text-right' },
        ]} />
      </div>
      <div>
        <h3 className="stf-act-title">Recent actions</h3>
        <DataTable rows={a.actions} empty="No recorded actions." columns={[
          { header: 'When', cell: (x) => fmtDateTime(x.createdAt) },
          { header: 'Action', cell: (x) => <span className="font-mono text-xs">{x.action}</span> },
          { header: 'On', cell: (x) => `${x.entityType}${x.entityId ? ` · ${x.entityId.slice(-8)}` : ''}` },
        ]} />
      </div>
    </div>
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
  const confirm = useConfirm();
  const [tab, setTab] = useState<'details' | 'activity'>('details');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<StaffRow | 'new' | null>(null);
  const list = useQuery({ queryKey: ['staff', showInactive], queryFn: () => api.get<StaffRow[]>(`/api/v1/admin/staff${showInactive ? '?includeInactive=true' : ''}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['staff'] });
  const toggleActive = useMutation({ mutationFn: (s: StaffRow) => api.put(`/api/v1/admin/staff/${s.id}`, { isActive: !s.isActive }), onSuccess: refresh });
  const revoke = useMutation({ mutationFn: (s: StaffRow) => api.post(`/api/v1/admin/staff/${s.id}/revoke-sessions`), onSuccess: refresh });
  if (!can('staff:manage')) return <p className="text-muted">Only a tenant admin can manage staff.</p>;
  const askToggle = async (s: StaffRow) => {
    const r = await confirm(s.isActive
      ? { title: `Deactivate ${s.name ?? 'this member'}?`, body: 'They are signed out everywhere immediately and cannot sign in until reactivated. Their history is kept.', confirmLabel: 'Deactivate' }
      : { title: `Reactivate ${s.name ?? 'this member'}?`, body: 'They can sign in again with their existing username and password.', confirmLabel: 'Reactivate', tone: 'primary' });
    if (r.ok) toggleActive.mutate(s);
  };
  return (
    <section aria-label="Staff">
      <PageHeader title="Staff management" actions={<Button onClick={() => setEditing('new')}>Add staff</Button>} />
      <Checkbox className="mb-4" label="Show deactivated" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
      {errText(toggleActive.error ?? revoke.error) && <Alert className="mb-4">{errText(toggleActive.error ?? revoke.error)}</Alert>}
      <div className="staff-table">
      <DataTable<StaffRow>
        rows={list.data}
        loading={list.isPending}
        onRowClick={(s) => { setTab('details'); setEditing(s); }}
        columns={[
          { header: 'Name', cell: (s) => <div className="st-name"><p>{s.name ?? '—'}{s.id === me.staffId && <span className="st-you">you</span>}</p><span>{s.phone}</span></div> },
          { header: 'Role', cell: (s) => <Badge tone={s.role === 'OWNER' ? 'brand' : 'muted'} className="whitespace-nowrap">{ROLE_LABEL[s.role] ?? s.role}</Badge> },
          { header: 'Sign-in', cell: (s) => <div className="st-login">{s.username ? <code>{s.username}</code> : <span className="text-muted">No username</span>}<span className="st-badges">{s.hasPassword ? <Badge tone="success">password set</Badge> : <Badge tone="warning">no password</Badge>}{s.totpEnabled && <Badge tone="success">2FA</Badge>}</span></div> },
          { header: 'Joined · shift', cell: (s) => <div className="st-sub"><p>{s.joiningDate ? fmtDate(s.joiningDate) : '—'}</p><span>{s.shiftStartTime ? `Shift ${to12h(s.shiftStartTime)}` : 'No shift'}</span></div> },
          { header: 'Last sign-in', cell: (s) => <span className="whitespace-nowrap">{s.lastLoginAt ? fmtDateTime(s.lastLoginAt) : 'Never'}</span> },
          { header: 'Status', cell: (s) => <Badge tone={s.isActive ? 'success' : 'muted'}>{s.isActive ? 'active' : 'deactivated'}</Badge> },
          {
            header: '',
            className: 'text-right',
            cell: (s) => s.id !== me.staffId && (
              <div className="st-actions" onClick={(ev) => ev.stopPropagation()}>
                {s.activeSessions > 0 && <Button size="sm" variant="ghost" onClick={() => revoke.mutate(s)}>Sign out ({s.activeSessions})</Button>}
                <Button size="sm" variant="ghost" disabled={toggleActive.isPending} onClick={() => void askToggle(s)}>{s.isActive ? 'Deactivate' : 'Reactivate'}</Button>
              </div>
            ),
          },
        ]}
      />
      </div>
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add staff member' : (editing?.name ?? 'Staff member')} size="lg">
        {editing !== null && (
          <div className="max-h-[75vh] overflow-y-auto pr-1">
            {editing !== 'new' && (
              <div role="tablist" aria-label="Staff member" className="cust-dlg-tabs mb-4 inline-flex">
                {(['details', 'activity'] as const).map((k) => (
                  <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)} className={`cust-dlg-tab ${tab === k ? 'is-on' : ''}`}>{k === 'details' ? 'Details & access' : 'Activity'}</button>
                ))}
              </div>
            )}
            {editing !== 'new' && tab === 'activity' ? <StaffActivity staff={editing} /> : (
              <>
                <StaffForm initial={editing === 'new' ? null : editing} onDone={() => { setEditing(null); refresh(); }} />
                {editing !== 'new' && <SignInForm key={editing.id} staff={editing} onDone={refresh} />}
              </>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}

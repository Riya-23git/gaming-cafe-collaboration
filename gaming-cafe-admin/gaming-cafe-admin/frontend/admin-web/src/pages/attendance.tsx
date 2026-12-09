import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Download, LogIn, LogOut, Pencil } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, Loading, PageHeader } from '../components/kit.js';
import { downloadFile } from '../components/ops-kit.js';
import { DateRangeFilter, fmtDate, fmtMinutes, localDate, rangeFor, ROLE_LABEL, Section, StatCard, type DateRange, TimeSelect } from '../components/admin-ui.js';

interface Row { id: string; date: string; status: string; staffId: string; staff: string | null; role: string; branchId: string; branch: string; clockIn: string | null; clockOut: string | null; shiftStart: string | null; lateMinutes: number; workedMinutes: number; notes: string | null; markedBy: string | null; manual: boolean }
interface Mine { today: string; graceMinutes: number; current: Row | null; checkedIn: boolean; history: Row[] }
interface Report {
  rows: Row[];
  summary: Array<{ staffId: string; name: string | null; role: string; shiftStart: string | null; present: number; halfDays: number; absent: number; leave: number; lateDays: number; lateMinutes: number; workedMinutes: number }>;
  today: { date: string; checkedIn: number; checkedOut: number; late: number; absent: number; notMarked: Array<{ staffId: string; name: string | null }> };
}
interface Member { id: string; name: string | null; role: string; isActive: boolean }
interface Branch { id: string; name: string }

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'muted'> = { PRESENT: 'success', HALF_DAY: 'warning', ABSENT: 'danger', LEAVE: 'muted' };
const StatusBadge = ({ s }: { s: string }) => <Badge tone={STATUS_TONE[s] ?? 'muted'}>{s.replace('_', ' ').toLowerCase()}</Badge>;

function MyAttendance() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['attendance-me'], queryFn: () => api.get<Mine>('/api/v1/admin/attendance/me') });
  const act = useMutation({
    mutationFn: (kind: 'check-in' | 'check-out') => api.post(`/api/v1/admin/attendance/me/${kind}`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['attendance-me'] });
      void qc.invalidateQueries({ queryKey: ['attendance'] });
    },
  });
  if (me.isPending) return <Loading />;
  if (me.error) return <Alert>{errText(me.error)}</Alert>;
  const m = me.data;
  const done = Boolean(m.current?.clockOut);
  return (
    <Section title="My attendance today" actions={<span className="text-xs text-muted">{fmtDate(m.today)} · late after {m.graceMinutes} min grace</span>}>
      <div className="flex flex-wrap items-center gap-4">
        <div className="text-sm">
          {m.current?.clockIn ? (
            <p>Checked in at <strong>{m.current.clockIn}</strong>{m.current.clockOut ? <> · out at <strong>{m.current.clockOut}</strong> ({fmtMinutes(m.current.workedMinutes)})</> : null}{m.current.lateMinutes > 0 && <span className="text-amber-300"> · {m.current.lateMinutes} min late</span>}</p>
          ) : m.current ? (
            <p>Marked <StatusBadge s={m.current.status} /> by a manager.</p>
          ) : (
            <p className="text-muted">Not checked in yet.</p>
          )}
        </div>
        <div className="ml-auto flex gap-2">
          {!m.current?.clockIn && <Button onClick={() => act.mutate('check-in')} disabled={act.isPending}><LogIn className="h-4 w-4" aria-hidden /> Check in</Button>}
          {m.checkedIn && <Button variant="glass" onClick={() => act.mutate('check-out')} disabled={act.isPending}><LogOut className="h-4 w-4" aria-hidden /> Check out</Button>}
          {done && <Badge tone="success">Day complete</Badge>}
        </div>
      </div>
      {errText(act.error) && <Alert className="mt-3">{errText(act.error)}</Alert>}
      {m.history.length > 1 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-muted">Last 14 days</summary>
          <ul className="mt-2 divide-y divide-line">
            {m.history.map((h) => (
              <li key={h.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                <span>{fmtDate(h.date)}</span>
                <span className="text-muted">{h.clockIn ?? '—'} – {h.clockOut ?? '—'} · {fmtMinutes(h.workedMinutes)}{h.lateMinutes ? ` · ${h.lateMinutes}m late` : ''}</span>
                <StatusBadge s={h.status} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}

function EditDialog({ open, initial, members, branches, onClose }: { open: boolean; initial: Partial<Row> | null; members: Member[]; branches: Branch[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState(() => ({
    staffId: initial?.staffId ?? '', branchId: initial?.branchId ?? branches[0]?.id ?? '', date: initial?.date ?? localDate(), status: initial?.status ?? 'PRESENT', clockIn: initial?.clockIn ?? '', clockOut: initial?.clockOut ?? '', notes: initial?.notes ?? '',
  }));
  const save = useMutation({
    mutationFn: () => api.put('/api/v1/admin/attendance', { ...f, clockIn: f.clockIn || null, clockOut: f.clockOut || null, notes: f.notes || undefined }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['attendance'] });
      onClose();
    },
  });
  const timed = f.status === 'PRESENT' || f.status === 'HALF_DAY';
  return (
    <Modal open={open} onClose={onClose} title={initial?.id ? 'Correct attendance' : 'Record attendance'}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Staff member">{(ids) => <Select {...ids} required value={f.staffId} disabled={Boolean(initial?.id)} onChange={(e) => setF({ ...f, staffId: e.target.value })}><option value="">Choose…</option>{members.filter((m) => m.isActive || m.id === f.staffId).map((m) => <option key={m.id} value={m.id}>{m.name ?? 'Staff'} · {ROLE_LABEL[m.role] ?? m.role}</option>)}</Select>}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">{(ids) => <Input {...ids} type="date" required max={localDate()} value={f.date} disabled={Boolean(initial?.id)} onChange={(e) => setF({ ...f, date: e.target.value })} />}</Field>
          <Field label="Branch">{(ids) => <Select {...ids} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        </div>
        <Field label="Status">{(ids) => <Select {...ids} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, ...(e.target.value === 'ABSENT' || e.target.value === 'LEAVE' ? { clockIn: '', clockOut: '' } : {}) })}><option value="PRESENT">Present</option><option value="HALF_DAY">Half day</option><option value="ABSENT">Absent</option><option value="LEAVE">Leave</option></Select>}</Field>
        {timed && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Check-in">{(ids) => <TimeSelect ids={ids} label="Check-in" step={5} allowEmpty value={f.clockIn} onChange={(t) => setF({ ...f, clockIn: t })} />}</Field>
            <Field label="Check-out">{(ids) => <TimeSelect ids={ids} label="Check-out" step={5} allowEmpty value={f.clockOut} onChange={(t) => setF({ ...f, clockOut: t })} />}</Field>
          </div>
        )}
        <Field label="Notes" hint="Reason for the correction (kept in the activity log)">{(ids) => <Textarea {...ids} rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
        {errText(save.error) && <Alert>{errText(save.error)}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending || !f.staffId || !f.branchId}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  );
}

function TeamAttendance() {
  const { can } = useAuth();
  const [range, setRange] = useState<DateRange>(() => rangeFor('week'));
  const [staffId, setStaffId] = useState('');
  const [editing, setEditing] = useState<Partial<Row> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const qs = `from=${range.from}&to=${range.to}${staffId ? `&staffId=${staffId}` : ''}`;
  const report = useQuery({ queryKey: ['attendance', qs], queryFn: () => api.get<Report>(`/api/v1/admin/attendance?${qs}`) });
  const members = useQuery({ queryKey: ['staff-directory'], queryFn: () => api.get<Member[]>('/api/v1/admin/staff-directory') });
  const branches = useQuery({ queryKey: ['branches-lite'], queryFn: () => api.getPage<Branch[]>('/api/v1/admin/branches?pageSize=100').then((r) => r.data) });
  const exp = (format: 'csv' | 'xlsx') => downloadFile(`/api/v1/admin/attendance?${qs}&format=${format}`, `attendance-${range.from}-to-${range.to}.${format}`).catch((e: unknown) => setErr(errText(e) ?? 'Export failed'));
  const t = report.data?.today;
  return (
    <>
      {t && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatCard label="On duty now" value={t.checkedIn} />
          <StatCard label="Checked out" value={t.checkedOut} />
          <StatCard label="Late today" value={t.late} tone={t.late ? 'warning' : undefined} />
          <StatCard label="Not marked" value={t.notMarked.length} hint={t.notMarked.slice(0, 3).map((n) => n.name).join(', ')} tone={t.notMarked.length ? 'danger' : undefined} />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangeFilter value={range} onChange={setRange} keys={['today', 'yesterday', 'week', 'month', 'custom']} />
        <Field label="Staff" className="w-48">{(ids) => <Select {...ids} value={staffId} onChange={(e) => setStaffId(e.target.value)}><option value="">Everyone</option>{members.data?.map((m) => <option key={m.id} value={m.id}>{m.name ?? 'Staff'}</option>)}</Select>}</Field>
        <div className="ml-auto flex gap-2">
          {can('report:export') && <><Button size="sm" variant="glass" onClick={() => void exp('xlsx')}><Download className="h-4 w-4" aria-hidden /> Excel</Button><Button size="sm" variant="ghost" onClick={() => void exp('csv')}>CSV</Button></>}
          <Button size="sm" onClick={() => setEditing({})}>Record attendance</Button>
        </div>
      </div>
      {err && <Alert className="mb-3">{err}</Alert>}
      {report.error && <Alert className="mb-3">{errText(report.error)}</Alert>}
      <Section title="Summary" className="mb-4">
        <DataTable
          loading={report.isPending}
          rows={report.data?.summary.map((s) => ({ ...s, id: s.staffId }))}
          empty="No staff."
          columns={[
            { header: 'Staff', cell: (s) => <><span className="block">{s.name}</span><span className="text-xs text-muted">{ROLE_LABEL[s.role] ?? s.role}{s.shiftStart ? ` · shift ${s.shiftStart}` : ''}</span></> },
            { header: 'Present', cell: (s) => s.present + (s.halfDays ? ` (+${s.halfDays} half)` : ''), className: 'text-right' },
            { header: 'Absent / leave', cell: (s) => `${s.absent} / ${s.leave}`, className: 'text-right' },
            { header: 'Late', cell: (s) => (s.lateDays ? `${s.lateDays} day${s.lateDays > 1 ? 's' : ''} · ${fmtMinutes(s.lateMinutes)}` : '—'), className: 'text-right' },
            { header: 'Worked', cell: (s) => fmtMinutes(s.workedMinutes), className: 'text-right' },
          ]}
        />
      </Section>
      <DataTable
        loading={report.isPending}
        rows={report.data?.rows}
        empty="No attendance recorded in this period."
        columns={[
          { header: 'Date', cell: (r) => fmtDate(r.date) },
          { header: 'Staff', cell: (r) => <><span className="block">{r.staff}</span><span className="text-xs text-muted">{r.branch}</span></> },
          { header: 'Status', cell: (r) => <StatusBadge s={r.status} /> },
          { header: 'In – out', cell: (r) => `${r.clockIn ?? '—'} – ${r.clockOut ?? (r.clockIn ? 'on duty' : '—')}` },
          { header: 'Worked', cell: (r) => (r.workedMinutes ? fmtMinutes(r.workedMinutes) : '—'), className: 'text-right' },
          { header: 'Late', cell: (r) => (r.lateMinutes ? <span className="text-amber-300">{r.lateMinutes} min</span> : '—'), className: 'text-right' },
          { header: 'Notes', cell: (r) => <span className="text-xs text-muted">{r.notes}{r.manual ? ` (recorded by ${r.markedBy ?? 'manager'})` : ''}</span> },
          { header: '', cell: (r) => <Button size="sm" variant="ghost" aria-label={`Correct ${r.staff} on ${r.date}`} onClick={() => setEditing(r)}><Pencil className="h-4 w-4" aria-hidden /></Button> },
        ]}
      />
      {editing && members.data && branches.data && <EditDialog key={editing.id ?? 'new'} open initial={editing} members={members.data} branches={branches.data} onClose={() => setEditing(null)} />}
    </>
  );
}

export function AttendancePage() {
  const { can } = useAuth();
  const manager = can('attendance:manage') || can('staff:manage');
  return (
    <section aria-label="Attendance">
      <PageHeader title="Attendance" />
      <div className="mb-6">{can('attendance:self') && <MyAttendance />}</div>
      {manager && <TeamAttendance />}
    </section>
  );
}

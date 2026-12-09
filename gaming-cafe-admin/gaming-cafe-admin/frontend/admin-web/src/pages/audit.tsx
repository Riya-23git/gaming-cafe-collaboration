import { useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Alert, Field, Input } from '@gcs/ui';
import { api } from '../services/api.js';
import { DataTable, errText, PageHeader } from '../components/kit.js';
import { DateRangeFilter, FilterSelect, fmtDateTime, Pagination, rangeFor, ROLE_LABEL, type DateRange } from '../components/admin-ui.js';

interface Entry { id: string; action: string; actorType: string; actorId: string | null; actorName: string | null; actorRole: string | null; entityType: string; entityId: string | null; before: unknown; after: unknown; ip: string | null; createdAt: string }
interface Facets { entityTypes: string[]; staff: Array<{ id: string; name: string | null; role: string; isActive: boolean }> }

const ACTION_GROUPS: Array<[string, string]> = [
  ['', 'All actions'],
  ['booking.', 'Bookings'],
  ['pos.', 'Payments & POS'],
  ['payment.refund', 'Refunds'],
  ['session.', 'Sessions'],
  ['shift.', 'Cash shifts'],
  ['attendance.', 'Attendance'],
  ['staff.', 'Staff'],
  ['customer.', 'Customers'],
  ['tenant.settings', 'Settings'],
  ['station.', 'Stations'],
];

/** Short, readable diff of what changed; the full JSON is a click away. */
function Changes({ e }: { e: Entry }) {
  const [open, setOpen] = useState(false);
  if (e.before == null && e.after == null) return <span className="text-muted">—</span>;
  return (
    <div>
      <button type="button" className="text-xs text-gold-300 underline-offset-2 hover:underline" onClick={(ev) => { ev.stopPropagation(); setOpen((o) => !o); }}>{open ? 'Hide' : 'Show'} details</button>
      {open && (
        <div className="mt-1 grid gap-1 text-xs sm:grid-cols-2">
          {([['Before', e.before], ['After', e.after]] as const).map(([l, v]) => (
            <Fragment key={l}>
              {v != null && <div><p className="text-muted">{l}</p><pre className="max-h-40 max-w-xs overflow-auto whitespace-pre-wrap break-all rounded bg-bg-2 p-2">{JSON.stringify(v, null, 1)}</pre></div>}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

export function AuditPage() {
  const [page, setPage] = useState(1);
  const [range, setRange] = useState<DateRange>(() => rangeFor('week'));
  const [actorId, setActorId] = useState('');
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [entityId, setEntityId] = useState('');
  const facets = useQuery({ queryKey: ['audit-facets'], queryFn: () => api.get<Facets>('/api/v1/admin/audit/facets'), staleTime: 60_000 });
  const params = new URLSearchParams({ page: String(page), from: range.from, to: range.to, ...(actorId ? { actorId } : {}), ...(entityType ? { entityType } : {}), ...(action ? { action } : {}), ...(entityId.trim() ? { entityId: entityId.trim() } : {}) });
  const q = useQuery({ queryKey: ['audit', params.toString()], queryFn: () => api.getPage<Entry[]>(`/api/v1/admin/audit?${params}`) });
  const reset = (fn: () => void) => { fn(); setPage(1); };
  return (
    <section aria-label="Activity log">
      <PageHeader title="Activity log" />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangeFilter value={range} onChange={(r) => reset(() => setRange(r))} />
      </div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <FilterSelect label="Staff member" value={actorId} onChange={(v) => reset(() => setActorId(v))} options={[['', 'Everyone'], ...(facets.data?.staff ?? []).map((s) => [s.id, `${s.name ?? 'Staff'} (${ROLE_LABEL[s.role] ?? s.role})${s.isActive ? '' : ' · inactive'}`] as [string, string])]} />
        <FilterSelect label="Action" value={action} onChange={(v) => reset(() => setAction(v))} options={ACTION_GROUPS} className="w-40" />
        <FilterSelect label="Item type" value={entityType} onChange={(v) => reset(() => setEntityType(v))} options={[['', 'Any'], ...(facets.data?.entityTypes ?? []).map((t) => [t, t] as [string, string])]} className="w-40" />
        <Field label="Item ID">{(ids) => <Input {...ids} placeholder="Exact ID" value={entityId} onChange={(e) => reset(() => setEntityId(e.target.value))} />}</Field>
      </div>
      {q.error && <Alert className="mb-4">{errText(q.error)}</Alert>}
      <DataTable<Entry>
        rows={q.data?.data}
        loading={q.isPending}
        empty="No activity matches these filters."
        columns={[
          { header: 'When', cell: (e) => fmtDateTime(e.createdAt) },
          { header: 'Who', cell: (e) => <><p>{e.actorName ?? e.actorType.toLowerCase()}</p>{e.actorRole && <p className="text-xs text-muted">{ROLE_LABEL[e.actorRole] ?? e.actorRole}</p>}</> },
          { header: 'Action', cell: (e) => <span className="font-mono text-xs text-brand-2">{e.action}</span> },
          { header: 'Item', cell: (e) => <>{e.entityType}{e.entityId && <span className="block font-mono text-xs text-muted">{e.entityId}</span>}</> },
          { header: 'Changes', cell: (e) => <Changes e={e} /> },
          { header: 'IP', cell: (e) => e.ip ?? '—' },
        ]}
      />
      <Pagination page={page} pageSize={50} total={q.data?.meta.total ?? 0} onPage={setPage} />
    </section>
  );
}

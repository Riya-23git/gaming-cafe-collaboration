import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import type { FieldErrors, FieldValues } from 'react-hook-form';
import { Alert, Badge, Button, Card, Checkbox, Input, Modal, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';

/** Shared building blocks for every Cafe Admin page (tables, resource CRUD, errors). */

export const errText = (e: unknown): string | null => (e instanceof ApiClientError ? e.message : e ? 'Something went wrong' : null);

/** Read a nested react-hook-form error message by dotted path. */
export function fieldError<T extends FieldValues>(errors: FieldErrors<T>, path: string): string | undefined {
  const node = path.split('.').reduce<unknown>((acc, k) => (acc as Record<string, unknown> | undefined)?.[k], errors) as { message?: string } | undefined;
  return node?.message;
}

/** Surface API validation details (path → message) next to the right fields. */
export function apiFieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiClientError) || !Array.isArray(e.details)) return {};
  return Object.fromEntries((e.details as Array<{ path: string; message: string }>).map((d) => [d.path, d.message]));
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
}

export function DataTable<T extends { id: string }>({ columns, rows, loading, empty = 'Nothing here yet.', onRowClick }: { columns: Column<T>[]; rows: T[] | undefined; loading?: boolean; empty?: ReactNode; onRowClick?: (row: T) => void }) {
  return (
    <Card className="overflow-x-auto">
      {loading ? (
        <div className="space-y-3 p-6" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-5 animate-pulse rounded bg-elevated" />
          ))}
        </div>
      ) : !rows?.length ? (
        <p className="p-6 text-sm text-muted">{empty}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
            <tr>{columns.map((c) => <th key={c.header} className={`p-3 font-medium ${c.className ?? ''}`}>{c.header}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr
                key={r.id}
                className={onRowClick ? 'cursor-pointer hover:bg-white/[0.03] focus-within:bg-white/[0.03]' : ''}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(r) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
              >
                {columns.map((c) => <td key={c.header} className={`p-3 ${c.className ?? ''}`}>{c.cell(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export const ActiveBadge = ({ active }: { active: boolean }) => <Badge tone={active ? 'success' : 'muted'}>{active ? 'active' : 'archived'}</Badge>;

/** Fetch a list endpoint with search/paging/archived toggle. */
export function useList<T>(endpoint: string, params: Record<string, string | undefined> = {}) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [includeInactive, setIncludeInactive] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const search = new URLSearchParams({ page: String(page), pageSize: '25', ...(debounced ? { q: debounced } : {}), ...(includeInactive ? { includeInactive: 'true' } : {}) });
  for (const [k, v] of Object.entries(params)) if (v) search.set(k, v);
  const query = useQuery({ queryKey: [endpoint, search.toString()], queryFn: () => api.getPage<T[]>(`/api/v1/admin${endpoint}?${search}`), placeholderData: keepPreviousData });
  return { query, q, setQ: (v: string) => { setQ(v); setPage(1); }, page, setPage, includeInactive, setIncludeInactive };
}

/**
 * Generic list + create/edit dialog for an admin resource. Forms receive `initial` (null when creating)
 * and a `save` function; delete archives when the record is referenced.
 */
export function ResourcePage<T extends { id: string; isActive?: boolean }>({
  title,
  description,
  endpoint,
  columns,
  canManage,
  renderForm,
  filters,
  params,
  newLabel = 'Add',
  archivable = true,
}: {
  title: string;
  description?: ReactNode;
  endpoint: string;
  columns: Column<T>[];
  canManage: boolean;
  renderForm: (props: { initial: T | null; save: (body: unknown) => Promise<void>; saving: boolean; error: unknown }) => ReactNode;
  filters?: ReactNode;
  params?: Record<string, string | undefined>;
  newLabel?: string;
  archivable?: boolean;
}) {
  const qc = useQueryClient();
  const list = useList<T>(endpoint, params);
  const [editing, setEditing] = useState<T | null | 'new'>(null);
  const save = useMutation({
    mutationFn: (body: unknown) => (editing && editing !== 'new' ? api.put(`/api/v1/admin${endpoint}/${editing.id}`, body) : api.post(`/api/v1/admin${endpoint}`, body)),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: [endpoint] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del<{ archived: boolean }>(`/api/v1/admin${endpoint}/${id}`),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: [endpoint] });
    },
  });
  const total = list.query.data?.meta.total ?? 0;
  return (
    <section aria-label={title}>
      <PageHeader title={title} description={description} actions={canManage && <Button onClick={() => { save.reset(); setEditing('new'); }}>{newLabel}</Button>} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input aria-label={`Search ${title.toLowerCase()}`} placeholder="Search…" className="max-w-xs" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        {filters}
        {archivable && <Checkbox label="Show archived" checked={list.includeInactive} onChange={(e) => list.setIncludeInactive(e.target.checked)} />}
      </div>
      {list.query.error && <Alert className="mb-4">{errText(list.query.error)}</Alert>}
      <DataTable columns={columns} rows={list.query.data?.data} loading={list.query.isPending} onRowClick={canManage ? (r) => { save.reset(); setEditing(r); } : undefined} />
      {total > 25 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <Button size="sm" variant="ghost" disabled={list.page === 1} onClick={() => list.setPage(list.page - 1)}>Previous</Button>
          <span className="text-muted">Page {list.page} of {Math.ceil(total / 25)}</span>
          <Button size="sm" variant="ghost" disabled={list.page * 25 >= total} onClick={() => list.setPage(list.page + 1)}>Next</Button>
        </div>
      )}
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? `${newLabel}` : `Edit`}>
        {editing !== null && (
          <div className="max-h-[75vh] space-y-4 overflow-y-auto pr-1">
            {renderForm({ initial: editing === 'new' ? null : editing, save: async (b) => { await save.mutateAsync(b).catch(() => undefined); }, saving: save.isPending, error: save.error })}
            {editing !== 'new' && (
              <div className="border-t border-line pt-4">
                {errText(remove.error) && <Alert className="mb-3">{errText(remove.error)}</Alert>}
                <Button variant="ghost" className="text-danger" disabled={remove.isPending} onClick={() => { if (window.confirm('Delete this item? Items with history are archived instead.')) remove.mutate(editing.id); }}>
                  {archivable ? 'Delete / archive' : 'Delete'}
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}

export function SaveBar({ saving, error, label = 'Save', invalid }: { saving: boolean; error: unknown; label?: string; invalid?: boolean }) {
  return (
    <div className="space-y-3 pt-2">
      {invalid && <Alert tone="warning">Please fix the highlighted fields.</Alert>}
      {errText(error) && <Alert>{errText(error)}</Alert>}
      <Button type="submit" disabled={saving}>{saving ? 'Saving…' : label}</Button>
    </div>
  );
}

export const Loading = () => <Spinner className="h-5 w-5" />;

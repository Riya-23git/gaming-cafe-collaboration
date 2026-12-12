import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import type { FieldErrors, FieldValues } from 'react-hook-form';
import { Alert, Badge, Button, Card, Checkbox, Input, Modal, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { Pencil, Trash2 } from 'lucide-react';
import { Pagination, useConfirm, useToast } from './admin-ui.js';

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
    <div className="adm-page-head">
      <div className="min-w-0">
        <h1 className="adm-page-title">{title}</h1>
        {description && <p className="adm-page-desc">{description}</p>}
      </div>
      {actions && <div className="adm-page-actions">{actions}</div>}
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
    <Card className="adm-table-wrap">
      {loading ? (
        <div className="space-y-3 p-6" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-9 animate-pulse rounded-lg bg-elevated" />
          ))}
        </div>
      ) : !rows?.length ? (
        <div className="adm-empty">{empty}</div>
      ) : (
        <table className="adm-table">
          <thead>
            <tr>{columns.map((c) => <th key={c.header} scope="col" className={c.className ?? ''}>{c.header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                className={onRowClick ? 'is-clickable' : ''}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(r) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
              >
                {columns.map((c) => <td key={c.header} data-label={c.header} className={c.className ?? ''}>{c.cell(r)}</td>)}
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
export function useList<T>(endpoint: string, params: Record<string, string | undefined> = {}, initialIncludeInactive = false) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [includeInactive, setIncludeInactive] = useState(initialIncludeInactive);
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
  renderList,
  inactiveLabel = 'Show archived',
  showInactive = false,
  rowActions,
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
  /** Draw the rows yourself (e.g. a card grid) instead of the table; `edit` opens the edit dialog. */
  renderList?: (rows: T[] | undefined, ctx: { loading: boolean; edit?: (row: T) => void }) => ReactNode;
  inactiveLabel?: string;
  /** List inactive rows too from the start (the checkbox still toggles it). */
  showInactive?: boolean;
  /** Edit and Delete buttons on every row; `name` labels the row in the confirmation (e.g. the item's name). */
  rowActions?: { name: (row: T) => string; noun: string };
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const list = useList<T>(endpoint, params, showInactive);
  const [editing, setEditing] = useState<T | null | 'new'>(null);
  const save = useMutation({
    mutationFn: (body: unknown) => (editing && editing !== 'new' ? api.put(`/api/v1/admin${endpoint}/${editing.id}`, body) : api.post(`/api/v1/admin${endpoint}`, body)),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: [endpoint] });
    },
  });
  const toast = useToast();
  const remove = useMutation({
    mutationFn: (id: string) => api.del<{ archived: boolean }>(`/api/v1/admin${endpoint}/${id}`),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: [endpoint] });
    },
  });
  /** Ask, then delete. Rows with history (past orders, bookings…) are archived by the server instead. */
  const askDelete = (row: T) => {
    const name = rowActions?.name(row) ?? 'this item';
    const noun = rowActions?.noun ?? 'item';
    void confirm({ title: `Delete “${name}”?`, body: `If this ${noun} was used before (for example in past orders), it is archived instead: it disappears from the list and the menu, and old records keep it.`, confirmLabel: 'Delete' }).then((r) => {
      if (!r.ok) return;
      remove.mutate(row.id, {
        onSuccess: (res) => toast(res?.archived ? { title: `“${name}” archived`, body: `It had past records, so it is hidden instead of deleted. Tick “${inactiveLabel}” to see it.`, tone: 'success' } : { title: `“${name}” deleted`, tone: 'success' }),
        onError: (e) => toast({ title: 'Could not delete', body: errText(e) ?? undefined, tone: 'danger', ms: 9000 }),
      });
    });
  };
  const edit = (row: T) => { save.reset(); setEditing(row); };
  const tableColumns: Column<T>[] = rowActions && canManage
    ? [...columns, {
        header: 'Actions',
        className: 'adm-col-act',
        cell: (r) => (
          <div className="adm-row-act" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <button type="button" className="adm-act-btn" onClick={() => edit(r)} aria-label={`Edit ${rowActions.name(r)}`} title="Edit"><Pencil className="h-4 w-4" aria-hidden /></button>
            {r.isActive === false
              ? <span className="adm-act-note">Archived</span>
              : <button type="button" className="adm-act-btn is-danger" disabled={remove.isPending} onClick={() => askDelete(r)} aria-label={`Delete ${rowActions.name(r)}`} title="Delete"><Trash2 className="h-4 w-4" aria-hidden /></button>}
          </div>
        ),
      }]
    : columns;
  const total = list.query.data?.meta.total ?? 0;
  return (
    <section aria-label={title}>
      <PageHeader title={title} description={description} actions={canManage && <Button onClick={() => { save.reset(); setEditing('new'); }}>{newLabel}</Button>} />
      <div className="adm-toolbar">
        <Input aria-label={`Search ${title.toLowerCase()}`} type="search" placeholder={`Search ${title.toLowerCase()}…`} className="adm-search" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
        {filters}
        {archivable && <Checkbox label={inactiveLabel} checked={list.includeInactive} onChange={(e) => list.setIncludeInactive(e.target.checked)} />}
      </div>
      {list.query.error && <Alert className="mb-4">{errText(list.query.error)}</Alert>}
      {renderList
        ? renderList(list.query.data?.data, { loading: list.query.isPending, edit: canManage ? (r) => { save.reset(); setEditing(r); } : undefined })
        : <DataTable columns={tableColumns} rows={list.query.data?.data} loading={list.query.isPending} onRowClick={canManage ? (r) => { save.reset(); setEditing(r); } : undefined} />}
      <Pagination page={list.page} pageSize={25} total={total} onPage={list.setPage} />
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? `${newLabel}` : `Edit`}>
        {editing !== null && (
          <div className="space-y-4">
            {renderForm({ initial: editing === 'new' ? null : editing, save: async (b) => { await save.mutateAsync(b).catch(() => undefined); }, saving: save.isPending, error: save.error })}
            {editing !== 'new' && (
              <div className="border-t border-line pt-4">
                {errText(remove.error) && <Alert className="mb-3">{errText(remove.error)}</Alert>}
                {rowActions ? (
                  <button type="button" className="adm-del-btn" disabled={remove.isPending || editing.isActive === false} onClick={() => askDelete(editing)}>
                    <Trash2 className="h-4 w-4" aria-hidden />{editing.isActive === false ? 'Already archived' : `Delete this ${rowActions.noun}`}
                  </button>
                ) : (
                  <button type="button" className="adm-del-btn" disabled={remove.isPending} onClick={() => { const id = editing.id; void confirm({ title: 'Delete this item?', body: 'Items with history are archived instead, so past records stay intact.', confirmLabel: 'Delete' }).then((r) => { if (r.ok) remove.mutate(id); }); }}>
                    <Trash2 className="h-4 w-4" aria-hidden />{archivable ? 'Delete / archive' : 'Delete'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}

export function SaveBar({ saving, error, label = 'Save', invalid, disabled = false, hint }: { saving: boolean; error: unknown; label?: string; invalid?: boolean; disabled?: boolean; hint?: string }) {
  return (
    <div className="adm-savebar">
      {invalid && <Alert tone="warning">Please fix the highlighted fields.</Alert>}
      {errText(error) && <Alert>{errText(error)}</Alert>}
      <Button type="submit" disabled={saving || disabled} className="w-full sm:w-auto">{saving ? 'Saving…' : label}</Button>
      {disabled && hint && <p className="adm-savebar-hint">{hint}</p>}
    </div>
  );
}

export const Loading = () => <Spinner className="h-5 w-5" />;

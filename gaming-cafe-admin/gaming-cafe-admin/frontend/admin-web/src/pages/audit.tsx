import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@gcs/ui';
import { api } from '../services/api.js';
import { DataTable, PageHeader } from '../components/kit.js';

interface Entry { id: string; action: string; actorType: string; actorId: string | null; entityType: string; entityId: string | null; ip: string | null; createdAt: string }

export function AuditPage() {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['audit', page], queryFn: () => api.getPage<Entry[]>(`/api/v1/admin/audit?page=${page}`) });
  const total = q.data?.meta.total ?? 0;
  return (
    <section aria-label="Activity log">
      <PageHeader title="Activity log" description="Every change made in this admin panel, by whom and when." />
      <DataTable<Entry>
        rows={q.data?.data}
        loading={q.isPending}
        columns={[
          { header: 'When', cell: (e) => new Date(e.createdAt).toLocaleString('en-IN') },
          { header: 'Action', cell: (e) => <span className="font-mono text-xs text-brand-2">{e.action}</span> },
          { header: 'By', cell: (e) => e.actorType.toLowerCase() },
          { header: 'Item', cell: (e) => e.entityType },
          { header: 'IP', cell: (e) => e.ip ?? '—' },
        ]}
      />
      <div className="mt-3 flex items-center gap-3 text-sm">
        <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</Button>
        <span className="text-muted">{total} entries</span>
        <Button size="sm" variant="ghost" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>Older</Button>
      </div>
    </section>
  );
}

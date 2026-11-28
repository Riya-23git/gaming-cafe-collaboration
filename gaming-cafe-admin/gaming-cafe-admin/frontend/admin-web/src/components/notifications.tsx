import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { api } from '../services/api.js';

interface Note { id: string; title: string; body: string; readAt: string | null; createdAt: string }

/** In-app notifications (e.g. low-stock alerts). Polls every minute. */
export function NotificationBell() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ unread: number; items: Note[] }>('/api/v1/admin/notifications'), refetchInterval: 60_000 });
  const read = useMutation({ mutationFn: (ids: string[]) => api.post('/api/v1/admin/notifications/read', { ids }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = q.data?.unread ?? 0;
  return (
    <div className="relative">
      <button
        type="button"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          const ids = q.data?.items.filter((n) => !n.readAt).map((n) => n.id) ?? [];
          if (!open && ids.length) read.mutate(ids);
        }}
        className="relative rounded-xl p-2 text-muted hover:bg-white/5 hover:text-ink"
      >
        <Bell className="h-5 w-5" aria-hidden />
        {unread > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-warning" />}
      </button>
      {open && (
        <div className="absolute left-0 z-30 mt-2 w-72 rounded-xl border border-line bg-card p-3 shadow-2xl md:left-auto md:right-0">
          {q.data?.items.length ? (
            <ul className="max-h-80 space-y-2 overflow-y-auto text-sm">
              {q.data.items.map((n) => (
                <li key={n.id}>
                  <p className="font-medium">{n.title}</p>
                  <p className="text-xs text-muted">{n.body}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No notifications.</p>
          )}
        </div>
      )}
    </div>
  );
}

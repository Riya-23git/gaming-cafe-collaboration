import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';

interface Note { id: string; title: string; body: string; readAt: string | null; createdAt: string }

/** In-app notifications (e.g. low-stock alerts). Polls every minute. */
export function NotificationBell() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ unread: number; items: Note[] }>('/api/v1/admin/notifications'), refetchInterval: 60_000 });
  const read = useMutation({ mutationFn: (ids: string[]) => api.post('/api/v1/admin/notifications/read', { ids }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = q.data?.unread ?? 0;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          const ids = q.data?.items.filter((n) => !n.readAt).map((n) => n.id) ?? [];
          if (!open && ids.length) read.mutate(ids);
        }}
        className="adm-icon-btn relative"
      >
        <Bell className="h-5 w-5" aria-hidden />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-warning px-1 text-[10px] font-bold leading-none text-black">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="adm-menu w-[min(20rem,calc(100vw-1.5rem))] p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-gold-300">Notifications</p>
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

import { X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/auth.js';
import { chime, useLive } from '../services/live.js';

interface Warning {
  sessionId: string;
  stationName: string;
  endsAt: string;
}

/** Five-minute warnings for running sessions, shown on every admin screen for staff who run the floor. */
export function LiveAlerts() {
  const { can } = useAuth();
  const [items, setItems] = useState<Warning[]>([]);
  useLive(can('floor:view') ? ['session-warning'] : [], (_e, p) => {
    const w = p as unknown as Warning;
    setItems((cur) => (cur.some((x) => x.sessionId === w.sessionId) ? cur : [...cur, w].slice(-4)));
    chime();
    setTimeout(() => setItems((cur) => cur.filter((x) => x.sessionId !== w.sessionId)), 60_000);
  });
  if (!items.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 w-[min(92vw,22rem)] space-y-2" role="region" aria-label="Session alerts" aria-live="assertive">
      {items.map((w) => (
        <div key={w.sessionId} className="flex items-start gap-3 rounded-2xl border border-amber-400/60 bg-card p-4 shadow-2xl">
          <div className="flex-1 text-sm">
            <p className="font-semibold text-amber-300">{w.stationName}: 5 minutes left</p>
            <p className="text-muted">Ends at {new Date(w.endsAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}. <Link to="/floor" className="text-cyan-300 underline">Open floor</Link></p>
          </div>
          <button type="button" onClick={() => setItems((cur) => cur.filter((x) => x.sessionId !== w.sessionId))} aria-label="Dismiss" className="text-muted hover:text-ink">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

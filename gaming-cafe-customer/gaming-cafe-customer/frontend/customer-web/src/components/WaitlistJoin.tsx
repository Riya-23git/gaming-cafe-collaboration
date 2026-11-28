import { useState } from 'react';
import { navigate } from 'vike/client/router';
import { Alert, Button, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { errorText } from '../services/pay.js';
import { consoleLabel } from '../lib/format.js';
import type { ConsoleType } from '../lib/types.js';

interface Props {
  branchId: string;
  consoles: ConsoleType[];
  consoleType?: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  players: number;
}

/** Shown when nothing is free: join the waitlist and get a WhatsApp message if a matching station frees up. */
export function WaitlistJoin(p: Props) {
  const [consoleType, setConsoleType] = useState(p.consoleType ?? p.consoles[0] ?? '');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const join = async () => {
    setState('busy');
    setError(null);
    const s = await api.refresh();
    if (!s) {
      await navigate(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }
    try {
      await api.post('/api/v1/me/waitlist', { branchId: p.branchId, consoleType, date: p.date, startMinute: p.startMinute, durationMinutes: p.durationMinutes, players: p.players });
      setState('done');
    } catch (e) {
      setError(errorText(e));
      setState('idle');
    }
  };
  if (state === 'done') return <Alert tone="success" className="mx-auto mt-6 max-w-lg">You’re on the waitlist. We’ll message you on WhatsApp if a {consoleLabel(consoleType)} frees up for this time.</Alert>;
  return (
    <div className="mx-auto mt-6 flex max-w-lg flex-wrap items-center justify-center gap-3">
      {!p.consoleType && p.consoles.length > 1 && (
        <>
          <label htmlFor="wl-console" className="sr-only">Console</label>
          <Select id="wl-console" value={consoleType} onChange={(e) => setConsoleType(e.target.value)} className="w-auto">
            {p.consoles.map((c) => <option key={c} value={c}>{consoleLabel(c)}</option>)}
          </Select>
        </>
      )}
      <Button variant="glass" disabled={state === 'busy' || !consoleType} onClick={() => void join()}>{state === 'busy' ? 'Joining…' : 'Tell me if a slot opens'}</Button>
      {error && <Alert className="w-full">{error}</Alert>}
    </div>
  );
}

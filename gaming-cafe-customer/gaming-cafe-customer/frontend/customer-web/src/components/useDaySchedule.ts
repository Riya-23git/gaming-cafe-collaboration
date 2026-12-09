import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';

/** Response of GET /api/v1/public/schedule?date= (minutes are from the cafe's local midnight). */
export interface DaySchedule {
  date: string;
  slotMinutes: number;
  nowMinute: number;
  stations: Array<{
    id: string;
    name: string;
    code: string;
    consoleType: string;
    branchId: string;
    maxPlayers: number;
    operational: boolean;
    hours: Array<{ open: number; close: number }>;
    /** Start minutes of the taken 15-minute slots (booked or held). Cancelled / expired bookings free theirs. */
    busy: number[];
    maintenance: Array<{ from: number; to: number }>;
  }>;
}
export type ScheduleStation = DaySchedule['stations'][number];

const SLOT = 15;

/**
 * Is one setup free for the whole window [from, to)? Same rule as the server: open the whole time, not in the past,
 * not under maintenance, and no taken 15-minute slot overlapping (slot.start < to AND slot.end > from).
 * Only for display; the server checks again when booking (database unique constraint per setup and slot).
 */
export function setupFreeFor(s: ScheduleStation, from: number, to: number, nowMinute: number): boolean {
  if (!s.operational || from < nowMinute) return false;
  if (!s.hours.some((h) => from >= h.open && to <= h.close)) return false;
  if (s.busy.some((b) => b < to && b + SLOT > from)) return false;
  return !s.maintenance.some((x) => x.from < to && x.to > from);
}

/**
 * The day's schedule for every setup, always read from the API (never cached in the browser), and kept live:
 * a booking, cancellation or reschedule anywhere (customer site or admin desk) publishes an "availability" event on
 * the public real-time channel and the schedule is fetched again. A 30-second poll and a refetch when the tab comes
 * back cover a dropped connection.
 */
export function useDaySchedule(date: string, branchId?: string) {
  const [data, setData] = useState<DaySchedule | null>(null);
  const [error, setError] = useState(false);
  const req = useRef(0);

  const load = useCallback(
    (quiet: boolean) => {
      const id = ++req.current;
      if (!quiet) {
        setData(null);
        setError(false);
      }
      const qs = new URLSearchParams({ date, ...(branchId ? { branchId } : {}) });
      fetch(`/api/v1/public/schedule?${qs}`, { headers: { accept: 'application/json' }, cache: 'no-store' })
        .then((r) => r.json() as Promise<{ ok: boolean; data: DaySchedule }>)
        .then((b) => {
          if (id !== req.current) return;
          if (!b.ok) throw new Error('schedule');
          setData(b.data);
          setError(false);
        })
        .catch(() => {
          if (id === req.current && !quiet) setError(true);
        });
    },
    [date, branchId],
  );

  useEffect(() => load(false), [load]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => load(true), 250);
    };
    const socket = io({ path: '/api/v1/realtime', auth: { kind: 'public' }, reconnectionDelay: 1000, reconnectionDelayMax: 10_000 });
    socket.on('availability', refresh);
    socket.io.on('reconnect', refresh);
    const poll = setInterval(() => load(true), 30_000);
    const onVisible = () => document.visibilityState === 'visible' && load(true);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      socket.disconnect();
    };
  }, [load]);

  return { data, error, reload: () => load(true) };
}

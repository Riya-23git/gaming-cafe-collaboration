import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api } from './api.js';

/**
 * Real-time connection for the Cafe Admin (floor, kitchen, POS, dashboard). One socket per tab. The server decides
 * which rooms the socket joins from the staff token and the cafe host; events only say *what* changed, and screens
 * refetch through the normal API. On every (re)connect all live screens refetch, so nothing is missed while offline;
 * a slow safety poll on each screen covers the rest.
 */

export type LiveEvent = 'floor' | 'booking' | 'order' | 'payment' | 'session' | 'session-warning' | 'session-alert' | 'shift';

let socket: Socket | null = null;
const connectedListeners = new Set<(c: boolean) => void>();

function liveSocket(): Socket {
  if (socket) return socket;
  socket = io({
    path: '/api/v1/realtime',
    transports: ['websocket', 'polling'],
    auth: (cb) => cb({ kind: 'staff', token: api.getAccessToken() }),
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  });
  const s = socket;
  s.on('connect', () => connectedListeners.forEach((l) => l(true)));
  s.on('disconnect', () => connectedListeners.forEach((l) => l(false)));
  // A rejected handshake (expired token) is not retried automatically: refresh the session, then reconnect.
  s.on('connect_error', (err) => {
    connectedListeners.forEach((l) => l(false));
    if (!s.active) {
      void api.refresh().then((session) => {
        if (session) setTimeout(() => s.connect(), 1000);
      });
    }
    void err;
  });
  s.on('session-ended', () => {
    s.disconnect();
    void api.refresh().then((session) => session && s.connect());
  });
  return s;
}

export function closeLive(): void {
  socket?.disconnect();
  socket = null;
}

/** Subscribe to live events; the handler gets the event name and payload. */
export function useLive(events: LiveEvent[], handler: (event: LiveEvent, payload: Record<string, unknown>) => void): boolean {
  const ref = useRef(handler);
  ref.current = handler;
  const [connected, setConnected] = useState(() => socket?.connected ?? false);
  const key = events.join(',');
  useEffect(() => {
    const s = liveSocket();
    const subs = key.split(',').map((e) => {
      const fn = (p: Record<string, unknown>) => ref.current(e as LiveEvent, p ?? {});
      s.on(e, fn);
      return [e, fn] as const;
    });
    const onConn = (c: boolean) => setConnected(c);
    connectedListeners.add(onConn);
    setConnected(s.connected);
    return () => {
      subs.forEach(([e, fn]) => s.off(e, fn));
      connectedListeners.delete(onConn);
    };
  }, [key]);
  return connected;
}

/**
 * Refetch the given queries whenever one of the events arrives or the socket (re)connects. Bursts are coalesced
 * (one refetch per 300 ms) so a busy evening does not hammer the API.
 */
export function useLiveQueries(events: LiveEvent[], keys: QueryKey[], filter?: (event: LiveEvent, payload: Record<string, unknown>) => boolean): boolean {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const refetch = () => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      for (const k of keysRef.current) void qc.invalidateQueries({ queryKey: k });
    }, 300);
  };
  const connected = useLive(events, (e, p) => {
    if (!filter || filter(e, p)) refetch();
  });
  const was = useRef(connected);
  useEffect(() => {
    if (connected && !was.current) refetch(); // resynchronise after a reconnect
    was.current = connected;
  });
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return connected;
}

/** Ticks every second (for countdowns). `offsetMs` = server time − device time, from the last snapshot. */
export function useNow(offsetMs = 0, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    setNow(Date.now() + offsetMs);
    const t = setInterval(() => setNow(Date.now() + offsetMs), everyMs);
    return () => clearInterval(t);
  }, [offsetMs, everyMs]);
  return now;
}

/** Short two-tone chime (Web Audio; silent until the user has interacted with the page). */
export function chime(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.16);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.18);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch {
    /* audio not available */
  }
}

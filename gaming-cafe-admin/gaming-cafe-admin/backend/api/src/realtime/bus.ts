import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { currentContext } from '../tenancy/context.js';

/**
 * Real-time event bus. Any process (API or worker) publishes to one Redis channel; every API process
 * subscribes and forwards to its own sockets. ROOMS ARE CHOSEN HERE, ON THE SERVER, from the event's type
 * and tenant — a client never names a room (spec §14). Payloads carry ids and statuses only; clients refetch
 * the data they are allowed to see through the normal authenticated API.
 *
 * Delivery is best effort: if Redis is down the event is dropped, and clients resynchronise on reconnect
 * and by a slow safety poll. Nothing depends on an event arriving.
 */

export const RT_CHANNEL = 'gcs:rt';

export type RtEvent =
  | { type: 'floor'; branchId: string; stationId?: string }
  | { type: 'booking'; branchId: string; bookingId: string; status: string; userId?: string | null }
  | { type: 'order'; branchId: string; orderId: string; status: string; bookingId?: string | null; created?: OrderCreated }
  | { type: 'payment'; branchId?: string | null; paymentId: string; status: string; bookingId?: string | null; orderId?: string | null; userId?: string | null }
  | { type: 'session'; branchId: string; sessionId: string; bookingId: string; status: string; userId?: string | null }
  | { type: 'session-warning'; branchId: string; sessionId: string; stationId: string; stationName: string; endsAt: string }
  | { type: 'shift'; branchId: string; shiftId: string; status: string }
  /** A session pop-up (reminder, started, time up, extension, completed) for the branch staff or for one customer. */
  | { type: 'session-alert'; branchId: string; bookingId: string; sessionId?: string | null; alertId: string; kind: string; audience: 'CUSTOMER' | 'STAFF'; userId?: string | null };

export interface RtEnvelope {
  t: string;
  e: RtEvent;
}

export const rooms = {
  staff: (t: string) => `s:${t}`,
  branch: (t: string, b: string) => `b:${t}:${b}`,
  user: (t: string, u: string) => `u:${t}:${u}`,
  public: (t: string) => `p:${t}`,
};

/** Socket event name + payload per room. Customers and the public see a reduced payload. */
export function route(env: RtEnvelope): Array<{ room: string; event: string; payload: Record<string, unknown> }> {
  const { t, e } = env;
  const out: Array<{ room: string; event: string; payload: Record<string, unknown> }> = [];
  if (e.type === 'session-alert') {
    // Staff alerts go to the branch only; customer alerts only to that customer (ids only, the text is fetched).
    if (e.audience === 'STAFF') out.push({ room: rooms.branch(t, e.branchId), event: e.type, payload: { ...e, userId: undefined } });
    else if (e.userId) out.push({ room: rooms.user(t, e.userId), event: e.type, payload: { bookingId: e.bookingId, sessionId: e.sessionId ?? null, alertId: e.alertId, kind: e.kind } });
    return out;
  }
  const staffRoom = 'branchId' in e && e.branchId ? rooms.branch(t, e.branchId) : rooms.staff(t);
  out.push({ room: staffRoom, event: e.type, payload: { ...e, userId: undefined } });
  if (e.type === 'floor' || e.type === 'booking' || e.type === 'session') {
    out.push({ room: rooms.public(t), event: 'availability', payload: { branchId: e.branchId } });
  }
  if ((e.type === 'booking' || e.type === 'payment' || e.type === 'session') && e.userId) {
    const id = e.type === 'booking' ? e.bookingId : e.type === 'session' ? e.bookingId : (e.bookingId ?? null);
    out.push({ room: rooms.user(t, e.userId), event: e.type, payload: { bookingId: id, status: e.status } });
  }
  return out;
}

/** Set on the 'order' event only when an order was just placed, so screens can announce it. */
export interface OrderCreated { orderNumber: string; total: string; source: string; byCustomer: boolean; bookingNumber: string | null; customer: string | null; station: string | null }

/** Publish an event for the current tenant (no-op outside a tenant context). Never throws. */
export async function publish(e: RtEvent): Promise<void> {
  const t = currentContext()?.tenant?.id;
  if (!t) return;
  try {
    await redis().publish(RT_CHANNEL, JSON.stringify({ t, e } satisfies RtEnvelope));
  } catch (err) {
    logger.warn({ err: (err as Error).message, type: e.type }, 'real-time publish failed (clients will resync)');
  }
}

/** Fire-and-forget variant for code paths that must not wait on Redis. */
export function emit(e: RtEvent): void {
  void publish(e);
}

/** Subscribes to the bus (one connection per API process). */
export function subscribe(onEvent: (env: RtEnvelope) => void): () => Promise<void> {
  const sub = new Redis(env().REDIS_URL, { maxRetriesPerRequest: null });
  sub.on('error', (err) => logger.warn({ err: err.message }, 'real-time subscriber error'));
  void sub.subscribe(RT_CHANNEL);
  sub.on('message', (_ch, raw) => {
    try {
      const parsed = JSON.parse(raw) as RtEnvelope;
      if (typeof parsed?.t === 'string' && parsed.e && typeof parsed.e.type === 'string') onEvent(parsed);
    } catch {
      logger.warn('ignored malformed real-time message');
    }
  });
  return async () => {
    await sub.quit().catch(() => sub.disconnect());
  };
}

import { bookingMoney, bookingPaymentStatus } from '@gcs/shared';
import { logger } from '../../lib/logger.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { emit } from '../../realtime/bus.js';
import { db } from './common.js';

/**
 * Session pop-up alerts for the customer and for the branch staff: the 15-minute reminder, session started,
 * time up, extension requested / started and session completed. Each alert is a row in session_alerts with a
 * UNIQUE dedupe key, so however often a step runs (sweep, page refresh, two API processes) an alert is created —
 * and pushed over the socket — exactly once. Clients show the unseen ones and mark them seen when closed.
 */

export type AlertKind = 'REMINDER' | 'STARTED' | 'TIME_UP' | 'EXTENSION_REQUESTED' | 'EXTENSION_STARTED' | 'COMPLETED';
type Audience = 'CUSTOMER' | 'STAFF';

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
export const clock = (d: Date) => new Intl.DateTimeFormat('en-IN', { timeZone: requireTenant().timezone, hour: 'numeric', minute: '2-digit', hour12: true }).format(d).toUpperCase();
const money = (v: string) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const minutesLabel = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** Everything a pop-up shows about one booking and its session, read fresh from the database. */
export async function sessionDetails(bookingId: string) {
  const b = await db().booking.findFirstOrThrow({
    where: { id: bookingId },
    include: {
      station: { select: { name: true, consoleType: true, stationGames: { take: 1, select: { game: { select: { title: true } } } } } },
      user: { select: { name: true } },
      gameSession: { include: { extensions: { orderBy: { createdAt: 'asc' } } } },
      _count: { select: { refunds: { where: { status: 'PENDING' } } } },
    },
  });
  const s = b.gameSession;
  const exts = (s?.extensions ?? []).filter((e) => e.status !== 'CANCELLED');
  const extensionMinutes = exts.reduce((n, e) => n + e.minutes, 0);
  const extensionAmount = exts.reduce((n, e) => n + Number(e.amount), 0).toFixed(2);
  const originalMinutes = b.originalDurationMinutes ?? Math.max(0, b.durationMinutes - extensionMinutes);
  const m = bookingMoney(b);
  const played = s?.playedSeconds ?? null;
  return {
    booking: b,
    session: s,
    data: {
      bookingNumber: b.bookingNumber,
      customerName: b.customerName ?? b.user?.name ?? 'Walk-in customer',
      stationName: b.station.name,
      game: b.station.stationGames[0]?.game.title ?? b.station.name,
      consoleType: b.station.consoleType,
      players: b.players,
      startAt: b.startAt.toISOString(),
      endAt: b.endAt.toISOString(),
      startedAt: s?.startedAt.toISOString() ?? null,
      endsAt: s && s.status !== 'ENDED' ? s.scheduledEndAt.toISOString() : null,
      endedAt: s?.endedAt?.toISOString() ?? null,
      originalMinutes,
      extensionMinutes,
      extensionAmount,
      overtimeMinutes: s?.overtimeMinutes ?? 0,
      overtimeAmount: s?.overtimeAmount.toFixed(2) ?? '0.00',
      playedMinutes: played == null ? null : Math.round(played / 60),
      total: m.total,
      paid: m.paid,
      due: m.outstanding,
      finalAmount: s?.finalAmount?.toFixed(2) ?? m.total,
      paymentStatus: bookingPaymentStatus({ ...b, pendingRefunds: b._count.refunds }),
    },
  };
}
export type SessionDetails = Awaited<ReturnType<typeof sessionDetails>>['data'];

/** Creates one alert (once per dedupe key) and pushes it. Returns false when it already existed. */
async function createAlert(a: {
  branchId: string;
  bookingId: string;
  sessionId?: string | null;
  userId?: string | null;
  audience: Audience;
  kind: AlertKind;
  title: string;
  body: string;
  data: Record<string, unknown>;
  dedupeKey: string;
}): Promise<boolean> {
  if (a.audience === 'CUSTOMER' && !a.userId) return false;
  try {
    const row = await db().sessionAlert.create({
      data: {
        tenantId: requireTenantId(),
        branchId: a.branchId,
        bookingId: a.bookingId,
        sessionId: a.sessionId ?? null,
        userId: a.audience === 'CUSTOMER' ? (a.userId ?? null) : null,
        audience: a.audience,
        kind: a.kind,
        title: a.title,
        body: a.body,
        data: a.data as Prisma.InputJsonValue,
        dedupeKey: a.dedupeKey.slice(0, 120),
      },
    });
    emit({ type: 'session-alert', branchId: a.branchId, bookingId: a.bookingId, sessionId: a.sessionId ?? null, alertId: row.id, kind: a.kind, audience: a.audience, userId: a.userId ?? null });
    return true;
  } catch (e) {
    if (isUnique(e)) return false;
    throw e;
  }
}

/** Builds and stores the customer and staff alert for one event. `key` makes the pair unique. */
export async function raiseSessionAlert(kind: AlertKind, bookingId: string, key: string, extra: { minutes?: number; amount?: string; minutesLeft?: number } = {}): Promise<boolean> {
  try {
    const { booking: b, session: s, data } = await sessionDetails(bookingId);
    const base = { branchId: b.branchId, bookingId, sessionId: s?.id ?? null, userId: b.userId, kind };
    const d = { ...data, ...extra };
    const who = data.customerName;
    const station = `${data.stationName}${data.game !== data.stationName ? ` (${data.game})` : ''}`;
    let customer: { title: string; body: string } | null = null;
    let staff: { title: string; body: string } | null = null;
    switch (kind) {
      case 'REMINDER': {
        const left = extra.minutesLeft ?? 15;
        const when = left >= 14 ? '15 minutes' : `${left} minute${left === 1 ? '' : 's'}`;
        customer = { title: `Your session starts in ${when}`, body: `Your gaming session will start in ${when}. Please get ready! ${station} at ${clock(b.startAt)}.` };
        staff = { title: 'Upcoming Booking!', body: `Customer ${who} has a gaming session starting in ${when}. ${station} · ${clock(b.startAt)} · ${minutesLabel(data.originalMinutes)}.` };
        break;
      }
      case 'STARTED':
        customer = { title: 'Your Gaming Session Has Started!', body: `${station} · ${minutesLabel(Math.round(((s?.scheduledEndAt.getTime() ?? 0) - (s?.startedAt.getTime() ?? 0)) / 60_000))} · started at ${s ? clock(s.startedAt) : ''}. Enjoy your game!` };
        staff = { title: 'Session started', body: `${who} started on ${station} at ${s ? clock(s.startedAt) : ''}. Ends at ${s ? clock(s.scheduledEndAt) : ''}.` };
        break;
      case 'TIME_UP':
        customer = { title: 'Your Gaming Session Has Ended!', body: 'Your booked time is over. End the session, or continue playing for more time.' };
        staff = { title: 'Session time over', body: `${who}'s time on ${station} is up. Waiting for them to end or continue.` };
        break;
      case 'EXTENSION_REQUESTED':
        customer = { title: 'Additional session time confirmed', body: `Additional session time confirmed (${minutesLabel(extra.minutes ?? 0)}, ${money(extra.amount ?? '0')}). Please wait for the admin to start your extended session.` };
        staff = {
          title: 'Extension requested',
          body: `Customer ${who} requested an additional ${extra.minutes ?? 0} minutes on ${station}. Original ${minutesLabel(data.originalMinutes)} · extra ${money(extra.amount ?? '0')} · total ${money(data.total)}. Press START SESSION to continue.`,
        };
        break;
      case 'EXTENSION_STARTED':
        customer = { title: 'Your extended session has started!', body: `${minutesLabel(extra.minutes ?? 0)} more on ${station}. Ends at ${s ? clock(s.scheduledEndAt) : ''}.` };
        break;
      case 'COMPLETED':
        customer = { title: 'Gaming Session Completed Successfully!', body: `${station} · played ${minutesLabel(data.playedMinutes ?? 0)} · final amount ${money(data.finalAmount)} (${data.paymentStatus.toLowerCase().replace(/_/g, ' ')}).` };
        staff = { title: 'Session completed', body: `${who} finished on ${station}. Final amount ${money(data.finalAmount)}${Number(data.due) > 0 ? ` · ${money(data.due)} to collect` : ' · paid'}.` };
        break;
    }
    let created = false;
    if (customer) created = (await createAlert({ ...base, audience: 'CUSTOMER', ...customer, data: d, dedupeKey: `${key}:c` })) || created;
    if (staff) created = (await createAlert({ ...base, audience: 'STAFF', ...staff, data: d, dedupeKey: `${key}:s` })) || created;
    return created;
  } catch (err) {
    // An alert must never break the action that triggered it.
    logger.warn({ bookingId, kind, err: (err as Error).message }, 'could not create session alert');
    return false;
  }
}

export const alertKey = {
  reminder: (bookingId: string) => `rem:${bookingId}`,
  started: (sessionId: string) => `start:${sessionId}`,
  timeUp: (sessionId: string, endsAt: Date) => `up:${sessionId}:${endsAt.getTime()}`,
  extensionRequested: (extensionId: string) => `extreq:${extensionId}`,
  extensionStarted: (extensionId: string) => `extgo:${extensionId}`,
  completed: (sessionId: string) => `done:${sessionId}`,
};

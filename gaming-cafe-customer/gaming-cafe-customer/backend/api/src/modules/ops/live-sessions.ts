import { addMinutes, bookingMoney, bookingPaymentStatus, remainingSeconds } from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { extendBooking } from '../booking/engine.js';
import type { Actor } from '../booking/state.js';
import { db, emitSession } from './common.js';
import { alertKey, raiseSessionAlert, sessionDetails } from './session-alerts.js';
import { EARLY_START_MINUTES, endSession } from './sessions.js';

/**
 * Live session board, shared by the admin dashboard and the customer account. All timing comes from the
 * database (booking start/end, session start and scheduled end) and every response carries `serverTime`, so
 * both screens count down to the same second and survive refresh, closing the browser and reconnecting.
 *
 * Phases (computed, never stored, so they cannot drift from the real records):
 *  UPCOMING → REMINDER_SENT (15-minute alert sent) → READY_TO_START (start time reached / checked in) →
 *  IN_PROGRESS → TIME_UP (countdown over: customer decides) → EXTENSION_REQUESTED (more time confirmed,
 *  waiting for staff) → EXTENSION_APPROVED (staff started the extra time; counting down again) → COMPLETED.
 *  CANCELLED covers cancelled, expired and no-show bookings.
 */

export const SESSION_REMINDER_MINUTES = 15;
/** How far ahead upcoming bookings appear on the live board. */
const LOOKAHEAD_MINUTES = 60;
/** Completed sessions stay on the board this long. */
const RECENT_MINUTES = 15;
/** Extra-time choices offered to customers when the countdown ends. */
export const EXTENSION_CHOICES = [30, 60, 120];

export type SessionPhase = 'UPCOMING' | 'REMINDER_SENT' | 'READY_TO_START' | 'IN_PROGRESS' | 'TIME_UP' | 'EXTENSION_REQUESTED' | 'EXTENSION_APPROVED' | 'COMPLETED' | 'CANCELLED';
const PHASE_ORDER: SessionPhase[] = ['TIME_UP', 'EXTENSION_REQUESTED', 'READY_TO_START', 'REMINDER_SENT', 'IN_PROGRESS', 'EXTENSION_APPROVED', 'UPCOMING', 'COMPLETED', 'CANCELLED'];

const viewInclude = {
  station: { select: { name: true, consoleType: true, stationGames: { take: 1, select: { game: { select: { title: true } } } } } },
  user: { select: { name: true, phone: true } },
  gameSession: { include: { extensions: { orderBy: { createdAt: 'asc' as const } } } },
  _count: { select: { refunds: { where: { status: 'PENDING' as const } } } },
};
type ViewRow = Awaited<ReturnType<typeof loadRows>>[number];
const loadRows = (where: Record<string, unknown>) => db().booking.findMany({ where, include: viewInclude, orderBy: { startAt: 'asc' }, take: 100 });

export function phaseOf(b: Pick<ViewRow, 'status' | 'startAt' | 'sessionReminderAt' | 'gameSession'>, now: Date): SessionPhase {
  if (b.status === 'CANCELLED' || b.status === 'EXPIRED' || b.status === 'NO_SHOW') return 'CANCELLED';
  const s = b.gameSession;
  if (b.status === 'COMPLETED' || s?.status === 'ENDED') return 'COMPLETED';
  if (s) {
    if (s.extensions.some((e) => e.status === 'REQUESTED')) return 'EXTENSION_REQUESTED';
    if (s.status === 'ACTIVE' && now >= s.scheduledEndAt) return 'TIME_UP';
    if (s.extensions.some((e) => e.status === 'APPROVED')) return 'EXTENSION_APPROVED';
    return 'IN_PROGRESS';
  }
  if (b.status === 'CHECKED_IN' || now >= b.startAt) return 'READY_TO_START';
  if (b.sessionReminderAt) return 'REMINDER_SENT';
  return 'UPCOMING';
}

function toView(b: ViewRow, now: Date, forStaff: boolean) {
  const s = b.gameSession;
  const phase = phaseOf(b, now);
  const exts = (s?.extensions ?? []).filter((e) => e.status !== 'CANCELLED');
  const pending = s?.extensions.find((e) => e.status === 'REQUESTED') ?? null;
  const extensionMinutes = exts.reduce((n, e) => n + e.minutes, 0);
  const originalMinutes = b.originalDurationMinutes ?? Math.max(0, b.durationMinutes - extensionMinutes);
  const money = bookingMoney(b);
  const running = s && s.status !== 'ENDED';
  const confirmed = b.status === 'CONFIRMED' || b.status === 'CHECKED_IN';
  return {
    bookingId: b.id,
    bookingNumber: b.bookingNumber,
    sessionId: s?.id ?? null,
    phase,
    bookingStatus: b.status,
    customerName: b.customerName ?? b.user?.name ?? 'Walk-in customer',
    ...(forStaff ? { customerPhone: b.customerPhone ?? b.user?.phone ?? null } : {}),
    stationName: b.station.name,
    game: b.station.stationGames[0]?.game.title ?? b.station.name,
    consoleType: b.station.consoleType,
    players: b.players,
    startAt: b.startAt.toISOString(),
    endAt: b.endAt.toISOString(),
    startedAt: s?.startedAt.toISOString() ?? null,
    /** The countdown target: the clients show endsAt − (their clock corrected by serverTime). */
    endsAt: running ? s.scheduledEndAt.toISOString() : null,
    paused: s?.status === 'PAUSED',
    remainingSeconds: running ? Math.max(0, remainingSeconds(s, now)) : null,
    endedAt: s?.endedAt?.toISOString() ?? null,
    originalMinutes,
    extensionMinutes,
    totalMinutes: originalMinutes + extensionMinutes,
    pendingExtension: pending ? { id: pending.id, minutes: pending.minutes, amount: pending.amount.toFixed(2), requestedAt: pending.requestedAt.toISOString() } : null,
    extensions: exts.map((e) => ({ id: e.id, minutes: e.minutes, amount: e.amount.toFixed(2), status: e.status, requestedAt: e.requestedAt.toISOString(), startedAt: e.startedAt?.toISOString() ?? null })),
    total: money.total,
    paid: money.paid,
    due: money.outstanding,
    finalAmount: s?.finalAmount?.toFixed(2) ?? null,
    paymentStatus: bookingPaymentStatus({ ...b, pendingRefunds: b._count.refunds }),
    // What the screens may offer (the API checks the same rules again).
    canStart: !s && confirmed && now >= addMinutes(b.startAt, -EARLY_START_MINUTES) && now < b.endAt,
    canStartExtension: Boolean(pending && s?.status === 'ACTIVE'),
    canEnd: Boolean(s && s.status === 'ACTIVE' && !pending && now.getTime() >= s.scheduledEndAt.getTime() - 60_000),
    canExtend: Boolean(s && s.status === 'ACTIVE' && !pending && now.getTime() >= s.scheduledEndAt.getTime() - 60_000 && requireTenant().booking.allowExtensions),
  };
}
export type LiveSessionView = ReturnType<typeof toView>;

/* ------------------------------------------------------------- sweep steps (also run on read) ----------------------- */

/** The 15-minute "starts soon" alert: once per confirmed booking, never for cancelled ones or running sessions. */
export async function sendSessionReminder(bookingId: string, now = new Date()): Promise<boolean> {
  const b = await db().booking.findFirst({ where: { id: bookingId, status: { in: ['CONFIRMED', 'CHECKED_IN'] }, sessionReminderAt: null, gameSession: { is: null } }, select: { id: true, startAt: true } });
  if (!b || b.startAt <= now || b.startAt > addMinutes(now, SESSION_REMINDER_MINUTES)) return false;
  const took = await db().booking.updateMany({ where: { id: bookingId, sessionReminderAt: null }, data: { sessionReminderAt: now } });
  if (!took.count) return false;
  await raiseSessionAlert('REMINDER', bookingId, alertKey.reminder(bookingId), { minutesLeft: Math.ceil((b.startAt.getTime() - now.getTime()) / 60_000) });
  return true;
}

/** The countdown reached zero: recorded once, the customer gets END / CONTINUE and staff are told. */
export async function markTimeUp(sessionId: string, now = new Date()): Promise<boolean> {
  const s = await db().gameSession.findFirst({ where: { id: sessionId, status: 'ACTIVE', timeUpAt: null, scheduledEndAt: { lte: now } }, select: { bookingId: true, scheduledEndAt: true, extensions: { where: { status: 'REQUESTED' }, select: { id: true } } } });
  if (!s || s.extensions.length) return false;
  const took = await db().gameSession.updateMany({ where: { id: sessionId, status: 'ACTIVE', timeUpAt: null, scheduledEndAt: s.scheduledEndAt }, data: { timeUpAt: now } });
  if (!took.count) return false;
  await db().sessionEvent.create({ data: { tenantId: requireTenantId(), sessionId, type: 'TIME_UP', actorType: 'SYSTEM', metadata: { scheduledEndAt: s.scheduledEndAt.toISOString() } } });
  await raiseSessionAlert('TIME_UP', s.bookingId, alertKey.timeUp(sessionId, s.scheduledEndAt));
  await emitSession(sessionId);
  return true;
}

/** Runs the reminder / time-up steps for rows on screen, so an alert never waits for the next sweep. */
async function catchUp(rows: ViewRow[], now: Date): Promise<boolean> {
  let changed = false;
  for (const b of rows) {
    const s = b.gameSession;
    if (!s && !b.sessionReminderAt && (b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && b.startAt > now && b.startAt <= addMinutes(now, SESSION_REMINDER_MINUTES)) {
      changed = (await sendSessionReminder(b.id, now)) || changed;
    }
    if (s && s.status === 'ACTIVE' && !s.timeUpAt && s.scheduledEndAt <= now) changed = (await markTimeUp(s.id, now)) || changed;
  }
  return changed;
}

/* ----------------------------------------------------------------- reads ------------------------------------------ */

const sortViews = (xs: LiveSessionView[]) => xs.sort((a, b) => PHASE_ORDER.indexOf(a.phase) - PHASE_ORDER.indexOf(b.phase) || a.startAt.localeCompare(b.startAt));

/** Staff board: upcoming (next hour), running and just-finished sessions of the given branches. */
export async function liveBoard(branchIds: string[], now = new Date()) {
  const where = {
    branchId: { in: branchIds },
    OR: [
      { status: { in: ['CONFIRMED' as const, 'CHECKED_IN' as const] }, startAt: { lte: addMinutes(now, LOOKAHEAD_MINUTES) }, endAt: { gt: now } },
      { status: 'IN_PROGRESS' as const },
      { status: 'COMPLETED' as const, completedAt: { gt: addMinutes(now, -RECENT_MINUTES) } },
    ],
  };
  let rows = await loadRows(where);
  if (await catchUp(rows, now)) rows = await loadRows(where);
  const alerts = await db().sessionAlert.findMany({
    where: { audience: 'STAFF', branchId: { in: branchIds }, seenAt: null, createdAt: { gt: addMinutes(now, -180) } },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { id: true, kind: true, title: true, body: true, data: true, bookingId: true, sessionId: true, createdAt: true },
  });
  return { serverTime: now.toISOString(), sessions: sortViews(rows.map((b) => toView(b, now, true))), alerts };
}

/** Customer: their bookings starting within the hour or running now, plus unseen pop-ups. */
export async function customerLive(userId: string, now = new Date()) {
  const where = {
    userId,
    OR: [
      { status: { in: ['CONFIRMED' as const, 'CHECKED_IN' as const] }, startAt: { lte: addMinutes(now, LOOKAHEAD_MINUTES) }, endAt: { gt: now } },
      { status: 'IN_PROGRESS' as const },
    ],
  };
  let rows = await loadRows(where);
  if (await catchUp(rows, now)) rows = await loadRows(where);
  const alerts = await db().sessionAlert.findMany({
    where: { audience: 'CUSTOMER', userId, seenAt: null, createdAt: { gt: addMinutes(now, -180) } },
    orderBy: { createdAt: 'asc' },
    take: 10,
    select: { id: true, kind: true, title: true, body: true, data: true, bookingId: true, sessionId: true, createdAt: true },
  });
  return { serverTime: now.toISOString(), sessions: sortViews(rows.map((b) => toView(b, now, false))), alerts };
}

export async function markAlertSeen(id: string, scope: { userId: string } | { branchIds: string[] }) {
  const where = 'userId' in scope ? { id, audience: 'CUSTOMER' as const, userId: scope.userId } : { id, audience: 'STAFF' as const, branchId: { in: scope.branchIds } };
  // Someone else's alert (or another cafe's id) is "not found", never a silent success.
  if (!(await db().sessionAlert.findFirst({ where, select: { id: true } }))) throw new AppError('NOT_FOUND', 'Alert not found');
  await db().sessionAlert.updateMany({ where: { ...where, seenAt: null }, data: { seenAt: new Date() } });
  return { seen: true };
}

/* ------------------------------------------------------------ customer actions ------------------------------------ */

async function ownSession(sessionId: string, userId: string) {
  const s = await db().gameSession.findFirst({ where: { id: sessionId, userId }, select: { id: true, branchId: true, bookingId: true, status: true, scheduledEndAt: true, extensions: { where: { status: 'REQUESTED' }, select: { id: true } } } });
  if (!s) throw new AppError('NOT_FOUND', 'Session not found');
  if (s.status === 'ENDED') throw new AppError('CONFLICT', 'This session has already ended');
  return s;
}

/** Extra-time choices with their price, checked against the next booking and the cafe's limits. */
export async function extensionOptions(sessionId: string, userId: string, now = new Date()) {
  const s = await ownSession(sessionId, userId);
  const step = requireTenant().booking.slotIncrementMinutes;
  const options = [];
  for (const minutes of EXTENSION_CHOICES.filter((m) => m % step === 0)) {
    try {
      const r = await extendBooking(s.bookingId, minutes, { type: 'CUSTOMER', id: userId }, { userId, now, preview: true });
      options.push({ minutes, amount: r.extraAmount, total: r.total, available: r.available, reason: r.available ? null : 'The station is booked next' });
    } catch (e) {
      options.push({ minutes, amount: null, total: null, available: false, reason: e instanceof AppError ? e.message : 'Not available' });
    }
  }
  return { serverTime: now.toISOString(), options };
}

/** END SESSION by the customer: only once the countdown is over (or within its last minute). */
export async function customerEndSession(sessionId: string, userId: string, now = new Date()) {
  const s = await ownSession(sessionId, userId);
  if (s.extensions.length) throw new AppError('CONFLICT', 'You have asked for more time. Please ask the staff if you want to stop now.');
  if (s.status !== 'ACTIVE' || now.getTime() < s.scheduledEndAt.getTime() - 60_000) throw new AppError('CONFLICT', 'You can end the session when your time is over. Ask the staff to stop early.');
  const actor: Actor = { type: 'CUSTOMER', id: userId };
  await endSession(sessionId, actor, [s.branchId], { waiveOvertime: false }, now);
  return (await sessionDetails(s.bookingId)).data;
}

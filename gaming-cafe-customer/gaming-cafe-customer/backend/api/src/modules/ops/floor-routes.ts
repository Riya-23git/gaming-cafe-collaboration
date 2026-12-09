import { Router } from 'express';
import { addMinutes, remainingSeconds } from '@gcs/shared';
import { checkInSchema, floorLayoutSchema, sessionEndSchema, sessionExtendSchema, stationStatusSchema } from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireTenant } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { requirePermission } from '../auth/middleware.js';
import { idParam, plain } from '../admin/crud.js';
import { balanceDue } from '../payments/engine.js';
import { accessibleBranchIds, db, emitFloor, resolveBranch, staffActor } from './common.js';
import { checkIn, endPreview, endSession, extendSession, findBookingByCode, pauseSession, resumeSession, startSession } from './sessions.js';
import { liveBoard, markAlertSeen } from './live-sessions.js';
import { cancelPendingExtension, startExtension } from './session-extensions.js';

/**
 * Live floor (Cafe Admin): station states, running sessions with their clocks, reservations, check-in and
 * session controls. Every write publishes a real-time event; screens refetch the snapshot.
 */
export const floorRouter: Router = Router();

/** A confirmed booking starting within this window marks its station "reserved". */
export const RESERVED_LEAD_MINUTES = 30;

export type FloorState = 'AVAILABLE' | 'RESERVED' | 'IN_USE' | 'MAINTENANCE' | 'OFFLINE';

export async function floorSnapshot(branchId: string, now = new Date()) {
  const [branch, stations, sessions, bookings, maintenance, openOrders] = await Promise.all([
    db().branch.findFirstOrThrow({ where: { id: branchId }, select: { id: true, name: true } }),
    db().station.findMany({ where: { branchId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, code: true, consoleType: true, maxPlayers: true, floorX: true, floorY: true, status: true } }),
    db().gameSession.findMany({
      where: { branchId, status: { in: ['ACTIVE', 'PAUSED'] } },
      include: {
        booking: { select: { id: true, bookingNumber: true, status: true, total: true, amountPaid: true, amountRefunded: true, players: true, customerName: true, customerPhone: true, source: true } },
        sessionEvents: { where: { type: 'OVERTIME' }, select: { id: true }, take: 1 },
      },
    }),
    db().booking.findMany({
      where: { branchId, status: { in: ['CONFIRMED', 'CHECKED_IN'] }, endAt: { gt: now }, startAt: { lt: addMinutes(now, 24 * 60) } },
      orderBy: { startAt: 'asc' },
      select: { id: true, bookingNumber: true, stationId: true, status: true, startAt: true, endAt: true, customerName: true, players: true, checkedInAt: true },
    }),
    db().stationMaintenance.findMany({ where: { station: { branchId }, resolvedAt: null, startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }, select: { stationId: true, reason: true } }),
    db().order.groupBy({ by: ['bookingId'], where: { branchId, bookingId: { not: null }, status: { in: ['CONFIRMED', 'PREPARING', 'READY'] } }, _count: { _all: true } }),
  ]);
  const ordersByBooking = new Map(openOrders.map((o) => [o.bookingId, o._count._all]));
  const rows = stations.map((st) => {
    const s = sessions.find((x) => x.stationId === st.id);
    const upcoming = bookings.filter((b) => b.stationId === st.id && (!s || b.id !== s.bookingId));
    const current = upcoming.find((b) => b.startAt <= addMinutes(now, RESERVED_LEAD_MINUTES));
    const next = upcoming.find((b) => b !== current) ?? null;
    const down = maintenance.find((m) => m.stationId === st.id);
    const state: FloorState = s ? 'IN_USE' : st.status === 'OFFLINE' ? 'OFFLINE' : st.status === 'MAINTENANCE' || down ? 'MAINTENANCE' : current ? 'RESERVED' : 'AVAILABLE';
    return {
      ...st,
      state,
      maintenanceReason: down?.reason ?? null,
      session: s
        ? {
            id: s.id,
            status: s.status,
            startedAt: s.startedAt,
            scheduledEndAt: s.scheduledEndAt,
            pausedAt: s.pausedAt,
            remainingSeconds: remainingSeconds(s, now),
            overtime: s.sessionEvents.length > 0 || remainingSeconds(s, now) < 0,
            warningSentAt: s.warningSentAt,
            bookingId: s.booking.id,
            bookingNumber: s.booking.bookingNumber,
            walkIn: s.booking.source === 'POS',
            customerName: s.booking.customerName,
            customerPhone: s.booking.customerPhone,
            players: s.booking.players,
            amount: s.booking.total.toFixed(2),
            balanceDue: balanceDue(s.booking),
            openOrders: ordersByBooking.get(s.booking.id) ?? 0,
          }
        : null,
      reservation: current ? plain(current) : null,
      next: next ? plain(next) : null,
    };
  });
  const count = (k: FloorState) => rows.filter((r) => r.state === k).length;
  return {
    serverTime: now.toISOString(),
    branch,
    counts: { total: rows.length, available: count('AVAILABLE'), reserved: count('RESERVED'), inUse: count('IN_USE'), maintenance: count('MAINTENANCE'), offline: count('OFFLINE') },
    stations: rows,
  };
}

floorRouter.get('/floor', requirePermission('floor:view'), async (req, res) => {
  const branchId = await resolveBranch(typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const ids = await accessibleBranchIds();
  const branches = await db().branch.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });
  const ops = requireTenant().operations;
  sendOk(res, { ...(await floorSnapshot(branchId)), branches, rules: { allowPause: ops.allowSessionPause, overtimeGraceMinutes: ops.overtimeGraceMinutes } });
});

floorRouter.put('/floor/layout', requirePermission('station:manage'), async (req, res) => {
  const body = floorLayoutSchema.parse(req.body);
  const ids = body.positions.map((p) => p.stationId);
  const stations = await db().station.findMany({ where: { id: { in: ids } }, select: { id: true, branchId: true } });
  if (stations.length !== new Set(ids).size) throw new AppError('NOT_FOUND', 'Station not found');
  const branches = await accessibleBranchIds();
  if (stations.some((s) => !branches.includes(s.branchId))) throw new AppError('NOT_FOUND', 'Station not found');
  await db().$transaction(async (tx) => {
    for (const p of body.positions) await tx.station.update({ where: { id: p.stationId }, data: { floorX: p.x, floorY: p.y } });
  });
  await audit({ action: 'floor.layout_saved', entityType: 'station', after: { count: body.positions.length } });
  for (const b of new Set(stations.map((s) => s.branchId))) emitFloor(b);
  sendOk(res, { saved: body.positions.length });
});

/** Quick status switch from the floor (e.g. a controller broke). Running sessions are not affected. */
floorRouter.put('/stations/:id/status', requirePermission('floor:view'), requirePermission('session:operate'), async (req, res) => {
  const body = stationStatusSchema.parse(req.body);
  const st = await db().station.findFirst({ where: { id: idParam(req) }, select: { id: true, branchId: true, status: true } });
  if (!st || !(await accessibleBranchIds()).includes(st.branchId)) throw new AppError('NOT_FOUND', 'Station not found');
  if (body.status !== 'ACTIVE' && !body.reason) throw new AppError('VALIDATION_FAILED', 'Add a reason', [{ path: 'reason', message: 'Required' }]);
  await db().station.update({ where: { id: st.id }, data: { status: body.status } });
  await audit({ action: 'station.status_changed', entityType: 'station', entityId: st.id, before: { status: st.status }, after: { status: body.status, reason: body.reason } });
  emitFloor(st.branchId, st.id);
  sendOk(res, { status: body.status });
});

// --------------------------------------------------------------------- check-in & sessions

floorRouter.post('/check-in', requirePermission('session:operate'), async (req, res) => {
  const body = checkInSchema.parse(req.body);
  const bookingId = body.bookingId ?? (await findBookingByCode(body.code!));
  sendOk(res, await checkIn(bookingId, staffActor(), { startSession: body.startSession, branchIds: await accessibleBranchIds() }));
});

floorRouter.post('/bookings/:id/start', requirePermission('session:operate'), async (req, res) => {
  const b = await db().booking.findFirst({ where: { id: idParam(req) }, select: { id: true, branchId: true } });
  if (!b || !(await accessibleBranchIds()).includes(b.branchId)) throw new AppError('NOT_FOUND', 'Booking not found');
  sendOk(res, await startSession(b.id, staffActor()));
});

floorRouter.post('/sessions/:id/pause', requirePermission('session:operate'), async (req, res) => {
  sendOk(res, await pauseSession(idParam(req), staffActor(), await accessibleBranchIds()));
});

floorRouter.post('/sessions/:id/resume', requirePermission('session:operate'), async (req, res) => {
  sendOk(res, await resumeSession(idParam(req), staffActor(), await accessibleBranchIds()));
});

floorRouter.post('/sessions/:id/extend', requirePermission('session:operate'), async (req, res) => {
  const body = sessionExtendSchema.parse(req.body);
  sendOk(res, await extendSession(idParam(req), body.minutes, staffActor(), await accessibleBranchIds(), body.preview));
});

floorRouter.get('/sessions/:id/end-preview', requirePermission('session:operate'), async (req, res) => {
  sendOk(res, await endPreview(idParam(req), await accessibleBranchIds()));
});

floorRouter.post('/sessions/:id/end', requirePermission('session:operate'), async (req, res) => {
  const body = sessionEndSchema.parse(req.body);
  sendOk(res, await endSession(idParam(req), staffActor(), await accessibleBranchIds(), { waiveOvertime: body.waiveOvertime, ...(body.reason ? { reason: body.reason } : {}) }));
});

/* ----------------------------------------------------------- live session board ----------------------------------- */

const liveQuery = z.object({ branchId: z.string().max(30).optional() });

/** Upcoming / running / just-finished sessions with server time (for synced countdowns) and unseen alerts. */
floorRouter.get('/live-sessions', requirePermission('floor:view'), async (req, res) => {
  const q = liveQuery.parse(req.query);
  const ids = await accessibleBranchIds();
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await liveBoard(q.branchId && ids.includes(q.branchId) ? [q.branchId] : ids));
});

/** START SESSION for extra time the customer asked for (the countdown runs again). */
floorRouter.post('/sessions/:id/start-extension', requirePermission('session:operate'), async (req, res) => {
  sendOk(res, await startExtension(idParam(req), staffActor(), await accessibleBranchIds()));
});

const cancelExtensionSchema = z.object({ reason: z.string().trim().min(2).max(300) });
floorRouter.post('/sessions/:id/extensions/cancel', requirePermission('session:operate'), async (req, res) => {
  const body = cancelExtensionSchema.parse(req.body ?? {});
  const s = await db().gameSession.findFirst({ where: { id: idParam(req) }, select: { id: true, branchId: true } });
  if (!s || !(await accessibleBranchIds()).includes(s.branchId)) throw new AppError('NOT_FOUND', 'Session not found');
  const cancelled = await cancelPendingExtension(s.id, staffActor(), body.reason);
  if (!cancelled) throw new AppError('CONFLICT', 'There is no extra time waiting to be started');
  sendOk(res, { cancelled });
});

floorRouter.post('/session-alerts/:id/seen', requirePermission('floor:view'), async (req, res) => {
  sendOk(res, await markAlertSeen(idParam(req), { branchIds: await accessibleBranchIds() }));
});

const historySchema = z.object({ branchId: z.string().optional(), stationId: z.string().optional(), page: z.coerce.number().int().min(1).default(1) });

/** Session history with every event (start, pause, extend, overtime, end). */
floorRouter.get('/sessions', requirePermission('floor:view'), async (req, res) => {
  const q = historySchema.parse(req.query);
  const ids = await accessibleBranchIds();
  const where = { branchId: q.branchId && ids.includes(q.branchId) ? q.branchId : { in: ids }, ...(q.stationId ? { stationId: q.stationId } : {}) };
  const [rows, total] = await Promise.all([
    db().gameSession.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      skip: (q.page - 1) * 30,
      take: 30,
      include: {
        station: { select: { name: true } },
        booking: { select: { bookingNumber: true, customerName: true, total: true } },
        sessionEvents: { orderBy: { createdAt: 'asc' }, select: { type: true, minutesDelta: true, amountDelta: true, actorType: true, createdAt: true } },
      },
    }),
    db().gameSession.count({ where }),
  ]);
  sendOk(res, plain(rows), { page: q.page, pageSize: 30, total });
});


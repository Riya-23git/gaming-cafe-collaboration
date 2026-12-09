import { Router } from 'express';
import { addDaysIso, addMoney, bookingMoney, bookingPaymentStatus, compareMoney, localIsoDate, subtractMoney, zonedDayRange, zonedParts } from '@gcs/shared';
import { isoDate } from '@gcs/validation';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { sendOk } from '../../http/response.js';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { floorSnapshot } from '../ops/floor-routes.js';
import { daysOf, METHODS, paymentsIn, refundsIn, resolveRange } from './collections.js';
import { plain } from './crud.js';

/**
 * Operational dashboard. Every number is computed from live records in the tenant's timezone —
 * nothing is estimated or invented; empty data shows as zero.
 */
export const dashboardRouter: Router = Router();

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const LIVE_BOOKING = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'] as const;

function openMinutes(hours: unknown, weekday: number): number {
  const day = (hours as Record<string, Array<{ open: string; close: string }>> | null)?.[DAY_KEYS[weekday]!] ?? [];
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return day.reduce((n, iv) => n + Math.max(0, toMin(iv.close) - toMin(iv.open)), 0);
}

dashboardRouter.get('/dashboard', requirePermission('dashboard:view'), async (_req, res) => {
  const tz = requireTenant().timezone;
  const now = new Date();
  const today = localIsoDate(now, tz);
  const { start, end } = zonedDayRange(today, tz);
  const weekStart = zonedDayRange(addDaysIso(today, -6), tz).start;
  const db = tenantDb();
  const capturedStatuses = { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as Array<'CAPTURED' | 'PARTIALLY_REFUNDED' | 'REFUNDED'> };

  const [revenueToday, refundsToday, bookingsToday, activeSessions, stations, branches, todaysBookings, pendingPayments, pendingBookings, ordersToday, openOrders, newCustomers, upcoming, weekPayments, weekBookings, lowStock, recent] =
    await Promise.all([
      db.payment.aggregate({ where: { status: capturedStatuses, capturedAt: { gte: start, lt: end } }, _sum: { amount: true } }),
      db.refund.aggregate({ where: { status: 'PROCESSED', processedAt: { gte: start, lt: end } }, _sum: { amount: true } }),
      db.booking.count({ where: { startAt: { gte: start, lt: end }, status: { in: [...LIVE_BOOKING, 'HELD', 'PENDING_PAYMENT'] } } }),
      db.gameSession.findMany({ where: { status: { in: ['ACTIVE', 'PAUSED'] } }, select: { stationId: true } }),
      db.station.findMany({ where: { isActive: true }, select: { id: true, status: true, branchId: true } }),
      db.branch.findMany({ where: { isActive: true }, select: { id: true, openingHours: true } }),
      db.booking.findMany({ where: { status: { in: [...LIVE_BOOKING] }, startAt: { lt: end }, endAt: { gt: start } }, select: { startAt: true, endAt: true } }),
      db.payment.count({ where: { status: { in: ['CREATED', 'PENDING', 'AUTHORIZED'] } } }),
      db.booking.count({ where: { status: 'PENDING_PAYMENT' } }),
      db.order.count({ where: { createdAt: { gte: start, lt: end }, status: { not: 'CANCELLED' } } }),
      db.order.count({ where: { status: { in: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY'] } } }),
      db.user.count({ where: { createdAt: { gte: start, lt: end }, staff: { is: null } } }),
      db.booking.findMany({
        where: { startAt: { gte: now }, status: { in: ['CONFIRMED', 'CHECKED_IN', 'PENDING_PAYMENT'] } },
        orderBy: { startAt: 'asc' },
        take: 8,
        select: { id: true, bookingNumber: true, startAt: true, durationMinutes: true, players: true, status: true, customerName: true, station: { select: { name: true } }, user: { select: { name: true, phone: true } } },
      }),
      db.payment.findMany({ where: { status: capturedStatuses, capturedAt: { gte: weekStart, lt: end } }, select: { amount: true, capturedAt: true } }),
      db.booking.findMany({ where: { startAt: { gte: weekStart, lt: end }, status: { in: [...LIVE_BOOKING] } }, select: { startAt: true } }),
      db.menuItem.count({ where: { isActive: true, trackInventory: true, stockQuantity: { lte: db.menuItem.fields.lowStockThreshold } } }),
      db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, action: true, actorType: true, entityType: true, createdAt: true } }),
    ]);

  const inUse = new Set(activeSessions.map((s) => s.stationId));
  const operational = stations.filter((s) => s.status === 'ACTIVE');
  const weekday = zonedParts(now, tz).weekday;
  const capacityMinutes = operational.reduce((n, s) => n + openMinutes(branches.find((b) => b.id === s.branchId)?.openingHours, weekday), 0);
  const bookedMinutes = todaysBookings.reduce((n, b) => n + Math.max(0, (Math.min(b.endAt.getTime(), end.getTime()) - Math.max(b.startAt.getTime(), start.getTime())) / 60_000), 0);

  const days = Array.from({ length: 7 }, (_, i) => addDaysIso(today, i - 6));
  const series = days.map((date) => ({
    date,
    revenue: weekPayments.filter((p) => p.capturedAt && localIsoDate(p.capturedAt, tz) === date).reduce((sum, p) => sum.plus(p.amount), new Prisma.Decimal(0)).toFixed(2),
    bookings: weekBookings.filter((b) => localIsoDate(b.startAt, tz) === date).length,
  }));

  sendOk(res, {
    date: today,
    timezone: tz,
    revenueToday: (revenueToday._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
    refundsToday: (refundsToday._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
    bookingsToday,
    activeSessions: activeSessions.length,
    stations: {
      total: stations.length,
      available: operational.filter((s) => !inUse.has(s.id)).length,
      inUse: inUse.size,
      maintenance: stations.filter((s) => s.status === 'MAINTENANCE').length,
      offline: stations.filter((s) => s.status === 'OFFLINE').length,
    },
    occupancyPercent: capacityMinutes > 0 ? Math.min(100, Math.round((bookedMinutes / capacityMinutes) * 100)) : 0,
    pendingPayments: pendingPayments + pendingBookings,
    foodOrders: { today: ordersToday, open: openOrders },
    newCustomers,
    lowStockItems: lowStock,
    upcomingBookings: plain(upcoming),
    last7Days: series,
    recentActivity: plain(recent),
  });
});

/* ------------------------------------------------------------------ overview (date range) -------------------------- */

const overviewQuery = z.object({ from: isoDate.optional(), to: isoDate.optional(), branchId: z.string().regex(/^c[a-z0-9]{20,29}$/).optional() });
const ACTIVE_COLLECTION = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'] as const;

/**
 * The admin dashboard for a date range (default today, cafe timezone). Booking and floor figures need
 * dashboard:view; money figures (revenue, payments, staff collections) need finance:view and are null otherwise.
 * "Advance collected" is money received for bookings before their slot started.
 */
dashboardRouter.get('/dashboard/overview', requirePermission('dashboard:view'), async (req, res) => {
  const tz = requireTenant().timezone;
  const now = new Date();
  const today = localIsoDate(now, tz);
  const q = overviewQuery.parse(req.query);
  const range = await resolveRange({ from: q.from ?? today, to: q.to ?? today, branchId: q.branchId }, 366);
  const staff = currentStaff();
  const finance = staff.permissions.includes('finance:view');
  const db = tenantDb();
  const branchWhere = { branchId: { in: range.branchIds } };
  const todayRange = zonedDayRange(today, tz);

  const [bookings, timeline, recentBookings, upcoming, outstandingRows, activeSessions, floors, attendance, members, payments, refunds] = await Promise.all([
    db.booking.findMany({ where: { ...branchWhere, startAt: { gte: range.start, lt: range.end } }, select: { id: true, status: true, source: true, total: true, amountPaid: true, amountRefunded: true, startAt: true } }),
    db.booking.findMany({
      where: { ...branchWhere, startAt: { gte: todayRange.start, lt: todayRange.end }, status: { notIn: ['EXPIRED'] } },
      orderBy: { startAt: 'asc' },
      take: 60,
      select: { id: true, bookingNumber: true, status: true, source: true, startAt: true, endAt: true, customerName: true, customerPhone: true, total: true, amountPaid: true, amountRefunded: true, station: { select: { name: true } } },
    }),
    db.booking.findMany({
      where: { ...branchWhere, status: { notIn: ['EXPIRED'] } },
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: { id: true, bookingNumber: true, status: true, source: true, startAt: true, createdAt: true, customerName: true, total: true, amountPaid: true, amountRefunded: true, station: { select: { name: true } } },
    }),
    db.booking.findMany({
      where: { ...branchWhere, startAt: { gte: now }, status: { in: ['CONFIRMED', 'PENDING_PAYMENT'] } },
      orderBy: { startAt: 'asc' },
      take: 8,
      select: { id: true, bookingNumber: true, status: true, source: true, startAt: true, durationMinutes: true, customerName: true, total: true, amountPaid: true, amountRefunded: true, station: { select: { name: true } } },
    }),
    db.booking.findMany({
      where: { ...branchWhere, status: { in: [...ACTIVE_COLLECTION] }, total: { gt: 0 }, startAt: { lt: range.end } },
      orderBy: { startAt: 'asc' },
      take: 1000,
      select: { id: true, bookingNumber: true, status: true, source: true, startAt: true, customerName: true, customerPhone: true, total: true, amountPaid: true, amountRefunded: true, station: { select: { name: true } } },
    }),
    db.gameSession.count({ where: { ...branchWhere, status: { in: ['ACTIVE', 'PAUSED'] } } }),
    Promise.all(range.branchIds.map((b) => floorSnapshot(b, now))),
    db.staffAttendance.findMany({ where: { date: new Date(`${today}T00:00:00Z`) }, select: { staffId: true, status: true, clockInAt: true, clockOutAt: true, lateMinutes: true } }),
    db.staff.findMany({ where: { isActive: true }, select: { id: true, role: true, user: { select: { name: true } } } }),
    finance ? paymentsIn(range) : Promise.resolve([]),
    finance ? refundsIn(range) : Promise.resolve([]),
  ]);

  const money = (b: { total: { toFixed(n: number): string }; amountPaid: { toFixed(n: number): string }; amountRefunded: { toFixed(n: number): string } }) => ({ ...bookingMoney(b), paymentStatus: bookingPaymentStatus(b) });
  const live = bookings.filter((b) => (ACTIVE_COLLECTION as readonly string[]).includes(b.status));
  const outstanding = outstandingRows.map((b) => ({ ...b, ...money(b) })).filter((b) => compareMoney(b.outstanding, '0.00') > 0);
  const rangeOutstanding = outstanding.filter((b) => b.startAt >= range.start);
  const amt = (p: { amount: { toFixed(n: number): string } }) => p.amount.toFixed(2);
  const processed = refunds.filter((r) => r.status === 'PROCESSED' && r.processedAt && r.processedAt >= range.start);
  const collected = addMoney('0.00', ...payments.map(amt));
  const refunded = addMoney('0.00', ...processed.map(amt));
  // Advance: booking payments received before the booking's slot started.
  const bookingStarts = new Map(
    (await (finance && payments.some((p) => p.booking) ? db.booking.findMany({ where: { id: { in: [...new Set(payments.filter((p) => p.booking).map((p) => p.booking!.id))] } }, select: { id: true, startAt: true } }) : Promise.resolve([]))).map((b) => [b.id, b.startAt]),
  );
  const advance = payments.filter((p) => p.booking && p.capturedAt! < (bookingStarts.get(p.booking.id) ?? new Date(0)));

  const floorCounts = floors.reduce(
    (a, f) => ({ total: a.total + f.counts.total, available: a.available + f.counts.available, reserved: a.reserved + f.counts.reserved, inUse: a.inUse + f.counts.inUse, maintenance: a.maintenance + f.counts.maintenance, offline: a.offline + f.counts.offline }),
    { total: 0, available: 0, reserved: 0, inUse: 0, maintenance: 0, offline: 0 },
  );
  const present = attendance.filter((a) => a.status === 'PRESENT' || a.status === 'HALF_DAY');

  // Revenue trends (finance only): daily for the range (at least the last 7 days), last 8 weeks, last 6 months.
  let trends: { daily: unknown[]; weekly: unknown[]; monthly: unknown[] } | null = null;
  if (finance) {
    const trendFrom = [addDaysIso(range.to, -6), addDaysIso(today, -7 * 8 + 1), `${addDaysIso(`${today.slice(0, 7)}-01`, -150).slice(0, 7)}-01`].sort()[0]!;
    const trendRange = await resolveRange({ from: trendFrom < range.from ? trendFrom : range.from, to: range.to > today ? range.to : today, branchId: q.branchId }, 400);
    const [tp, tr] = await Promise.all([paymentsIn(trendRange), refundsIn(trendRange)]);
    const tpr = tr.filter((r) => r.status === 'PROCESSED' && r.processedAt && r.processedAt >= trendRange.start);
    const day = (d: Date) => localIsoDate(d, tz);
    const dailyFrom = range.from <= addDaysIso(range.to, -6) ? range.from : addDaysIso(range.to, -6);
    const net = (pred: (d: string) => boolean) => {
      const c = addMoney('0.00', ...tp.filter((p) => pred(day(p.capturedAt!))).map(amt));
      const r = addMoney('0.00', ...tpr.filter((x) => pred(day(x.processedAt!))).map(amt));
      return { collected: c, refunded: r, net: subtractMoney(c, r) };
    };
    const weekStart = (d: string) => addDaysIso(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
    const thisWeek = weekStart(today);
    trends = {
      daily: daysOf(dailyFrom, range.to).slice(-92).map((date) => ({ date, ...net((d) => d === date) })),
      weekly: Array.from({ length: 8 }, (_, i) => addDaysIso(thisWeek, -7 * (7 - i))).map((w) => ({ week: w, ...net((d) => d >= w && d <= addDaysIso(w, 6)) })),
      monthly: Array.from({ length: 6 }, (_, i) => {
        const [y, m] = today.split('-').map(Number) as [number, number];
        const dt = new Date(Date.UTC(y, m - 1 - (5 - i), 1));
        return dt.toISOString().slice(0, 7);
      }).map((month) => ({ month, ...net((d) => d.startsWith(month)) })),
    };
  }

  const lowStockItems = await db.menuItem.count({ where: { isActive: true, trackInventory: true, stockQuantity: { lte: db.menuItem.fields.lowStockThreshold } } });
  const names = new Map(members.map((m) => [m.id, m.user.name ?? 'Staff']));
  const actions = await db.auditLog.groupBy({ by: ['actorId'], where: { actorType: 'STAFF', createdAt: { gte: range.start, lt: range.end } }, _count: { _all: true } });
  const staffActivity = members.map((m) => {
    const mine = payments.filter((p) => p.receivedById === m.id);
    const att = attendance.find((a) => a.staffId === m.id);
    return {
      staffId: m.id,
      name: names.get(m.id),
      role: m.role,
      actions: actions.find((a) => a.actorId === m.id)?._count._all ?? 0,
      collections: finance ? mine.length : null,
      collected: finance ? addMoney('0.00', ...mine.map(amt)) : null,
      attendance: att ? { status: att.status, checkedIn: Boolean(att.clockInAt && !att.clockOutAt), clockInAt: att.clockInAt, clockOutAt: att.clockOutAt, lateMinutes: att.lateMinutes } : null,
    };
  });

  sendOk(res, {
    range: { from: range.from, to: range.to, today, timezone: tz },
    finance,
    cards: {
      bookings: bookings.filter((b) => b.status !== 'EXPIRED' && b.status !== 'HELD').length,
      confirmedBookings: live.length,
      onlineBookings: bookings.filter((b) => b.source === 'ONLINE' && b.status !== 'EXPIRED' && b.status !== 'HELD').length,
      officeBookings: bookings.filter((b) => b.source === 'ADMIN').length,
      walkInBookings: bookings.filter((b) => b.source === 'POS').length,
      cancelled: bookings.filter((b) => b.status === 'CANCELLED').length,
      noShows: bookings.filter((b) => b.status === 'NO_SHOW').length,
      activeSessions,
      availableStations: floorCounts.available,
      totalStations: floorCounts.total,
      pendingPayments: { count: rangeOutstanding.length, amount: addMoney('0.00', ...rangeOutstanding.map((b) => b.outstanding)) },
      revenue: finance ? { collected, refunded, net: subtractMoney(collected, refunded), transactions: payments.length } : null,
      advanceCollected: finance ? { amount: addMoney('0.00', ...advance.map(amt)), count: advance.length } : null,
      staffAttendance: { present: present.length, checkedIn: attendance.filter((a) => a.clockInAt && !a.clockOutAt).length, late: attendance.filter((a) => a.lateMinutes > 0).length, total: members.length },
    },
    stations: { counts: floorCounts, branches: floors.map((f) => ({ branch: f.branch, counts: f.counts, stations: f.stations.map((s) => ({ id: s.id, name: s.name, consoleType: s.consoleType, state: s.state, session: s.session ? { customerName: s.session.customerName, scheduledEndAt: s.session.scheduledEndAt, remainingSeconds: s.session.remainingSeconds, bookingId: s.session.bookingId } : null, reservation: s.reservation, next: s.next })) })) },
    timeline: timeline.map((b) => ({ ...(plain(b) as object), station: b.station.name, ...money(b) })),
    recentBookings: recentBookings.map((b) => ({ ...(plain(b) as object), station: b.station.name, ...money(b) })),
    upcoming: upcoming.map((b) => ({ ...(plain(b) as object), station: b.station.name, ...money(b) })),
    pendingCollection: outstanding.slice(0, 10).map((b) => ({ id: b.id, bookingNumber: b.bookingNumber, status: b.status, source: b.source, startAt: b.startAt, customerName: b.customerName, customerPhone: b.customerPhone, station: b.station.name, total: b.total, paid: b.paid, outstanding: b.outstanding, paymentStatus: b.paymentStatus })),
    pendingCollectionTotal: { count: outstanding.length, amount: addMoney('0.00', ...outstanding.map((b) => b.outstanding)) },
    recentPayments: finance
      ? [...payments].reverse().slice(0, 8).map((p) => ({ id: p.id, method: p.method, amount: amt(p), capturedAt: p.capturedAt, bookingNumber: p.booking?.bookingNumber ?? null, bookingId: p.booking?.id ?? null, orderNumber: p.order?.orderNumber ?? null, customer: p.booking?.customerName ?? p.user?.name ?? null, reference: (p.metadata as { reference?: string } | null)?.reference ?? null, collectedBy: p.receivedById ? (names.get(p.receivedById) ?? 'Former staff') : 'Online' }))
      : null,
    sources: (['ONLINE', 'ADMIN', 'POS'] as const).map((s) => ({ source: s, bookings: live.filter((b) => b.source === s).length, value: addMoney('0.00', ...live.filter((b) => b.source === s).map((b) => b.total.toFixed(2))), collected: finance ? addMoney('0.00', ...payments.filter((p) => p.booking?.source === s).map(amt)) : null })),
    byMethod: finance ? METHODS.map((m) => ({ method: m, amount: addMoney('0.00', ...payments.filter((p) => p.method === m).map(amt)), count: payments.filter((p) => p.method === m).length })) : null,
    trends,
    staffActivity,
    lowStockItems,
  });
});

/* ------------------------------------------------------------------ activity log ----------------------------------- */

const auditQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  actorId: z.string().max(30).optional(),
  entityType: z.string().trim().max(60).optional(),
  entityId: z.string().trim().max(60).optional(),
  action: z.string().trim().max(100).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

dashboardRouter.get('/audit', requirePermission('audit:view'), async (req, res) => {
  const q = auditQuery.parse(req.query);
  const tz = requireTenant().timezone;
  const db = tenantDb();
  const where = {
    ...(q.actorId ? { actorId: q.actorId } : {}),
    ...(q.entityType ? { entityType: q.entityType } : {}),
    ...(q.entityId ? { entityId: q.entityId } : {}),
    ...(q.action ? { action: { startsWith: q.action } } : {}),
    ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: zonedDayRange(q.from, tz).start } : {}), ...(q.to ? { lt: zonedDayRange(q.to, tz).end } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    db.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * 50, take: 50, select: { id: true, action: true, actorType: true, actorId: true, entityType: true, entityId: true, before: true, after: true, ip: true, createdAt: true } }),
    db.auditLog.count({ where }),
  ]);
  const staffIds = [...new Set(rows.filter((r) => r.actorType === 'STAFF' && r.actorId).map((r) => r.actorId!))];
  const staff = staffIds.length ? await db.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, role: true, user: { select: { name: true } } } }) : [];
  sendOk(
    res,
    rows.map((r) => {
      const s = staff.find((x) => x.id === r.actorId);
      return { ...(plain(r) as object), actorName: s ? (s.user.name ?? 'Staff') : r.actorType === 'CUSTOMER' ? 'Customer' : r.actorType === 'SYSTEM' ? 'System' : r.actorType === 'WEBHOOK' ? 'Payment gateway' : r.actorType === 'PLATFORM_ADMIN' ? 'Platform admin' : null, actorRole: s?.role ?? null };
    }),
    { page: q.page, pageSize: 50, total },
  );
});

/** Distinct values for the activity-log filters. */
dashboardRouter.get('/audit/facets', requirePermission('audit:view'), async (_req, res) => {
  const db = tenantDb();
  const [entities, staff] = await Promise.all([
    db.auditLog.groupBy({ by: ['entityType'], _count: { _all: true }, orderBy: { entityType: 'asc' } }),
    db.staff.findMany({ select: { id: true, role: true, isActive: true, user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } }),
  ]);
  sendOk(res, { entityTypes: entities.map((e) => e.entityType), staff: staff.map((s) => ({ id: s.id, name: s.user.name, role: s.role, isActive: s.isActive })) });
});

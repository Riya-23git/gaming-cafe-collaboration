import { Router } from 'express';
import { addDaysIso, localIsoDate, zonedDayRange, zonedParts } from '@gcs/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { sendOk } from '../../http/response.js';
import { requireTenant } from '../../tenancy/context.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { requirePermission } from '../auth/middleware.js';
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

dashboardRouter.get('/audit', requirePermission('audit:view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const db = tenantDb();
  const [rows, total] = await Promise.all([
    db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * 50, take: 50, select: { id: true, action: true, actorType: true, actorId: true, entityType: true, entityId: true, ip: true, createdAt: true } }),
    db.auditLog.count(),
  ]);
  sendOk(res, plain(rows), { page, pageSize: 50, total });
});

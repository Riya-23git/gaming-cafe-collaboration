import { addDaysIso, atomicSlotsFor, zonedDayRange } from '@gcs/shared';
import type { RescheduleInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { checkSlotRules, loadBookableStation, priceSession } from '../booking/quote.js';
import { formatSlot, type Actor } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { db, emitBooking, emitFloor } from './common.js';

/**
 * Station-based schedule (day and week views) and staff rescheduling. A reschedule moves the booking's slots in one
 * transaction (delete own slots, insert new ones): if the new time overlaps anything, the UNIQUE slot constraint
 * rolls the whole move back and the booking keeps its original time. The agreed price is kept.
 */

const SHOWN = ['HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] as const;
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export async function calendar(branchId: string, from: string, days: number) {
  const tz = requireTenant().timezone;
  const start = zonedDayRange(from, tz).start;
  const end = zonedDayRange(addDaysIso(from, days - 1), tz).end;
  const [branch, stations, bookings, maintenance] = await Promise.all([
    db().branch.findFirstOrThrow({ where: { id: branchId }, select: { id: true, name: true, openingHours: true } }),
    db().station.findMany({ where: { branchId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, code: true, consoleType: true, status: true } }),
    db().booking.findMany({
      where: { branchId, status: { in: [...SHOWN] }, startAt: { lt: end }, endAt: { gt: start } },
      orderBy: { startAt: 'asc' },
      select: { id: true, bookingNumber: true, stationId: true, status: true, source: true, startAt: true, endAt: true, durationMinutes: true, players: true, customerName: true, customerPhone: true, total: true, amountPaid: true, amountRefunded: true },
    }),
    db().stationMaintenance.findMany({ where: { station: { branchId }, resolvedAt: null, startsAt: { lt: end }, OR: [{ endsAt: null }, { endsAt: { gt: start } }] }, select: { stationId: true, startsAt: true, endsAt: true, reason: true } }),
  ]);
  return {
    from,
    days,
    timezone: tz,
    branch: { id: branch.id, name: branch.name, openingHours: branch.openingHours },
    stations,
    bookings: bookings.map((b) => ({ ...b, total: b.total.toFixed(2), amountPaid: b.amountPaid.toFixed(2), amountRefunded: b.amountRefunded.toFixed(2) })),
    maintenance,
  };
}

/** Moves a confirmed (not yet started) booking to another time and/or station at the same branch. */
export async function reschedule(bookingId: string, input: RescheduleInput, actor: Actor, branchIds: string[], now = new Date()) {
  const b = await db().booking.findFirst({ where: { id: bookingId }, include: { station: { select: { name: true } } } });
  if (!b || !branchIds.includes(b.branchId)) throw new AppError('NOT_FOUND', 'Booking not found');
  if (!['CONFIRMED', 'HELD', 'PENDING_PAYMENT'].includes(b.status)) throw new AppError('CONFLICT', 'Only bookings that have not started can be rescheduled');
  if (input.durationMinutes !== b.durationMinutes) throw new AppError('VALIDATION_FAILED', 'Rescheduling keeps the same length. Use Extend to add time.', [{ path: 'durationMinutes', message: 'Must stay the same' }]);
  const { startAt, endAt } = checkSlotRules({ date: input.date, startMinute: input.startMinute, durationMinutes: input.durationMinutes }, now, { staff: true });
  const station = await loadBookableStation(db(), input.stationId, b.players, startAt, endAt);
  if (station.branchId !== b.branchId) throw new AppError('VALIDATION_FAILED', 'Pick a station at the same branch', [{ path: 'stationId', message: 'Other branch' }]);
  if (station.id === b.stationId && startAt.getTime() === b.startAt.getTime()) throw new AppError('VALIDATION_FAILED', 'That is the current time and station');
  const slots = atomicSlotsFor(startAt, input.durationMinutes);
  const clash = await db().bookingSlot.count({ where: { stationId: station.id, slotStart: { in: slots }, bookingId: { not: bookingId } } });
  const newPrice = (await priceSession(db(), station, startAt, input.durationMinutes, b.players)).subtotal;
  if (input.preview) return { preview: true as const, available: clash === 0, startAt: startAt.toISOString(), endAt: endAt.toISOString(), stationName: station.name, keptPrice: b.total.toFixed(2), listPriceAtNewTime: newPrice };
  if (clash) throw new AppError('CONFLICT', `${station.name} is booked at that time`, [{ path: 'startMinute', message: 'Overlaps another booking' }]);
  const from = `${b.station.name}, ${formatSlot(b.startAt)}`;
  const to = `${station.name}, ${formatSlot(startAt)}`;
  try {
    await db().$transaction(async (tx) => {
      const tenantId = requireTenantId();
      await tx.bookingSlot.deleteMany({ where: { bookingId } });
      await tx.bookingSlot.createMany({ data: slots.map((slotStart) => ({ tenantId, stationId: station.id, bookingId, slotStart })) });
      const moved = await tx.booking.updateMany({ where: { id: bookingId, version: b.version, status: b.status }, data: { stationId: station.id, startAt, endAt, version: { increment: 1 } } });
      if (!moved.count) throw new AppError('CONFLICT', 'This booking was just updated. Please try again.');
      await tx.bookingStatusHistory.create({ data: { tenantId, bookingId, fromStatus: b.status, toStatus: b.status, actorType: actor.type, actorId: actor.id, reason: `Rescheduled from ${from} to ${to}${input.reason ? `: ${input.reason}` : ''}`.slice(0, 500), metadata: { fromStationId: b.stationId, fromStartAt: b.startAt.toISOString(), toStationId: station.id, toStartAt: startAt.toISOString() } } });
    });
  } catch (e) {
    if (isUnique(e)) throw new AppError('CONFLICT', `${station.name} was just booked at that time`, [{ path: 'startMinute', message: 'Overlaps another booking' }]);
    throw e;
  }
  await audit({ action: 'booking.rescheduled', entityType: 'booking', entityId: bookingId, before: { stationId: b.stationId, startAt: b.startAt }, after: { stationId: station.id, startAt, reason: input.reason ?? null } });
  if (b.userId && b.status === 'CONFIRMED') await notifyCustomer({ userId: b.userId, templateKey: 'booking_confirmed', params: [b.bookingNumber, station.name, formatSlot(startAt)], title: `Booking ${b.bookingNumber} moved`, data: { bookingId } });
  await emitBooking(bookingId);
  if (b.stationId !== station.id) emitFloor(b.branchId, b.stationId);
  return { preview: false as const, available: true, startAt: startAt.toISOString(), endAt: endAt.toISOString(), stationName: station.name, keptPrice: b.total.toFixed(2), listPriceAtNewTime: newPrice };
}

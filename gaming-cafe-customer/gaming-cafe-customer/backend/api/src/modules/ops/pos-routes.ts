import { Router } from 'express';
import { addMinutes, ATOMIC_SLOT_MINUTES, ceilToSlot, compareMoney, floorToSlot, KITCHEN_OPEN_STATUSES, localIsoDate, subtractMoney, zonedDayRange, zonedParts } from '@gcs/shared';
import {
  addFoodSchema,
  attendanceListSchema,
  attendanceSchema,
  calendarQuerySchema,
  cashMovementSchema,
  collectPaymentSchema,
  discountSchema,
  invoiceCancelSchema,
  invoiceIssueSchema,
  invoiceListSchema,
  isoDate,
  kitchenListSchema,
  money,
  orderActionSchema,
  posSaleSchema,
  rescheduleSchema,
  shiftCloseSchema,
  shiftListSchema,
  shiftOpenSchema,
} from '@gcs/validation';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { idempotencyKeyOf, idempotent } from '../../http/middleware/idempotency.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';
import { idParam, plain } from '../admin/crud.js';
import { withinOpeningHours } from '../booking/availability.js';
import { balanceDue } from '../payments/engine.js';
import { accessibleBranchIds, assertBranchAccess, db, resolveBranch, staffActor } from './common.js';
import { calendar, reschedule } from './calendar.js';
import { cancelInvoice, issueInvoice, loadBill, renderInvoicePdf, sendInvoice, type BillTarget } from './invoices.js';
import { orderAction } from './orders.js';
import { addFoodToBooking, applyDiscount, checkPaymentLink, collectPayments, createPaymentLink, posSale, previewSale, upiQr } from './pos.js';
import { dayClose, gstCsv, gstReport } from './reports.js';
import { cashMovement, closeShift, myOpenShift, openShift, shiftSummary } from './shifts.js';

/** Cafe Admin counter operations: POS, kitchen, invoices, shifts & cash, day reports, calendar. */
export const posRouter: Router = Router();

const cuid = z.string().regex(/^c[a-z0-9]{20,29}$/, 'Invalid id');
const targetSchema = z.union([z.object({ bookingId: cuid }), z.object({ orderId: cuid })]);
type Hours = Record<string, Array<{ open: string; close: string }>>;

async function checkedTarget(raw: unknown): Promise<BillTarget> {
  const t = targetSchema.parse(raw);
  const branchId =
    'bookingId' in t
      ? (await db().booking.findFirst({ where: { id: t.bookingId }, select: { branchId: true } }))?.branchId
      : (await db().order.findFirst({ where: { id: t.orderId }, select: { branchId: true } }))?.branchId;
  if (!branchId || !(await accessibleBranchIds()).includes(branchId)) throw new AppError('NOT_FOUND', 'Bill not found');
  return t;
}

async function billWithInvoice(target: BillTarget) {
  const bill = await loadBill(target);
  const invoice = await db().taxInvoice.findFirst({ where: { status: 'ISSUED', ...(bill.kind === 'BOOKING' ? { bookingId: bill.id } : { orderId: bill.id }) }, select: { id: true, invoiceNumber: true, total: true, issuedAt: true } });
  return { ...bill, invoice: invoice ? { ...invoice, total: invoice.total.toFixed(2) } : null };
}

// ------------------------------------------------------------------------------------------------ POS

/** Everything the walk-in screen needs: stations free now (and for how long), the menu, the cafe's rules. */
posRouter.get('/pos/walk-in-options', requirePermission('pos:operate'), async (req, res) => {
  const branchId = await resolveBranch(typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const now = new Date();
  const tenant = requireTenant();
  const horizon = addMinutes(floorToSlot(now), tenant.booking.maxBookingMinutes + ATOMIC_SLOT_MINUTES);
  const [branch, stations, running, slots, items, shift] = await Promise.all([
    db().branch.findFirstOrThrow({ where: { id: branchId }, select: { id: true, name: true, openingHours: true, upiVpa: true } }),
    db().station.findMany({ where: { branchId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, code: true, consoleType: true, maxPlayers: true, status: true, basePricePerHour: true } }),
    db().gameSession.findMany({ where: { branchId, status: { in: ['ACTIVE', 'PAUSED'] } }, select: { stationId: true } }),
    db().bookingSlot.findMany({ where: { station: { branchId }, slotStart: { gte: floorToSlot(now), lt: horizon } }, select: { stationId: true, slotStart: true }, orderBy: { slotStart: 'asc' } }),
    db().menuItem.findMany({ where: { isActive: true, isAvailable: true, category: { isActive: true } }, orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }], select: { id: true, name: true, price: true, isVeg: true, trackInventory: true, stockQuantity: true, category: { select: { name: true } } } }),
    db().staffShift.findFirst({ where: { staffId: currentStaff().staffId, status: 'OPEN' }, select: { id: true, branchId: true } }),
  ]);
  const local = zonedParts(now, tenant.timezone);
  const busy = new Set(running.map((r) => r.stationId));
  const options = stations.map((s) => {
    if (s.status !== 'ACTIVE') return { ...s, basePricePerHour: s.basePricePerHour.toFixed(2), available: false, reason: s.status === 'OFFLINE' ? 'Offline' : 'Maintenance', freeMinutes: 0 };
    if (busy.has(s.id)) return { ...s, basePricePerHour: s.basePricePerHour.toFixed(2), available: false, reason: 'In use', freeMinutes: 0 };
    const nextTaken = slots.find((x) => x.stationId === s.id && x.slotStart.getTime() + ATOMIC_SLOT_MINUTES * 60_000 > now.getTime());
    let free = nextTaken ? Math.floor((nextTaken.slotStart.getTime() - now.getTime()) / 60_000) : tenant.booking.maxBookingMinutes;
    // Also stop at closing time: the longest 15-minute multiple that still fits the opening hours.
    let fit = 0;
    for (let m = 15; m <= Math.min(free, tenant.booking.maxBookingMinutes); m += 15) {
      const end = ceilToSlot(addMinutes(now, m));
      const endLocal = local.minuteOfDay + Math.round((end.getTime() - floorToSlot(now).getTime()) / 60_000);
      if (!withinOpeningHours(branch.openingHours as Hours, local.weekday, local.minuteOfDay - (local.minuteOfDay % 15), endLocal)) break;
      fit = m;
    }
    free = Math.min(free - (free % 15), fit);
    return { ...s, basePricePerHour: s.basePricePerHour.toFixed(2), available: free >= 15, reason: free >= 15 ? null : nextTaken ? 'Booked soon' : 'Closing', freeMinutes: Math.max(0, free), nextBookingAt: nextTaken?.slotStart ?? null };
  });
  const branches = await db().branch.findMany({ where: { id: { in: await accessibleBranchIds() } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });
  sendOk(res, {
    branch: { id: branch.id, name: branch.name, hasUpi: Boolean(branch.upiVpa) },
    branches,
    stations: options,
    menu: items.map((i) => ({ id: i.id, name: i.name, price: i.price.toFixed(2), isVeg: i.isVeg, category: i.category.name, stock: i.trackInventory ? i.stockQuantity : null })),
    rules: { minMinutes: Math.min(tenant.booking.minBookingMinutes, 30), maxMinutes: tenant.booking.maxBookingMinutes, staffDiscountLimitPercent: tenant.operations.staffDiscountLimitPercent, canDiscountFreely: currentStaff().permissions.includes('pricing:manage') },
    shift: shift ? { id: shift.id, branchId: shift.branchId } : null,
    serverTime: now.toISOString(),
  });
});

posRouter.post('/pos/sale/preview', requirePermission('pos:operate'), async (req, res) => {
  const body = posSaleSchema.parse({ ...(req.body as object), preview: true });
  sendOk(res, await previewSale(body));
});

/** Walk-in session and/or food sale, with optional discount and payments. Idempotency-Key required. */
posRouter.post('/pos/sale', requirePermission('pos:operate'), async (req, res) => {
  const body = posSaleSchema.parse(req.body);
  const key = idempotencyKeyOf(req, true);
  const r = await idempotent(`pos-sale:${currentStaff().staffId}`, key, body, async () => {
    const out = await posSale(body, staffActor());
    return { status: 201, data: { ...out, bill: await billWithInvoice(out.target) } };
  });
  sendOk(res, plain(r.data), undefined, r.status);
});

/** Open bills at the counter: running and finished sessions with money due, unpaid counter orders. */
posRouter.get('/pos/bills', requirePermission('pos:operate'), async (req, res) => {
  const ids = await accessibleBranchIds();
  const branchId = typeof req.query.branchId === 'string' && ids.includes(req.query.branchId) ? req.query.branchId : null;
  const since = addMinutes(new Date(), -48 * 60);
  const [bookings, orders] = await Promise.all([
    db().booking.findMany({
      where: { branchId: branchId ?? { in: ids }, OR: [{ status: { in: ['CHECKED_IN', 'IN_PROGRESS'] } }, { status: 'COMPLETED', completedAt: { gte: since } }] },
      orderBy: { startAt: 'asc' },
      select: { id: true, bookingNumber: true, status: true, source: true, customerName: true, customerPhone: true, total: true, amountPaid: true, amountRefunded: true, startAt: true, endAt: true, station: { select: { name: true } }, gameSession: { select: { id: true, status: true, scheduledEndAt: true } } },
    }),
    db().order.findMany({ where: { branchId: branchId ?? { in: ids }, bookingId: null, status: { not: 'CANCELLED' }, createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, select: { id: true, orderNumber: true, status: true, total: true, amountPaid: true, createdAt: true, user: { select: { name: true, phone: true } } } }),
  ]);
  sendOk(res, {
    bookings: bookings
      .filter((b) => b.status !== 'COMPLETED' || compareMoney(balanceDue(b), '0.00') > 0)
      .map((b) => ({ ...(plain(b) as object), kind: 'BOOKING', balanceDue: balanceDue(b) })),
    orders: orders
      .map((o) => ({ ...(plain(o) as object), kind: 'ORDER', balanceDue: subtractMoney(o.total.toFixed(2), o.amountPaid.toFixed(2)) }))
      .filter((o) => compareMoney(o.balanceDue, '0.00') > 0),
  });
});

posRouter.get('/pos/bill', requirePermission('pos:operate'), async (req, res) => {
  sendOk(res, plain(await billWithInvoice(await checkedTarget(req.query))));
});

posRouter.post('/pos/bill/discount', requirePermission('pos:operate'), async (req, res) => {
  const body = z.object({ target: targetSchema, discount: discountSchema }).parse(req.body);
  const target = await checkedTarget(body.target);
  const amount = await applyDiscount(target, body.discount, staffActor());
  sendOk(res, { discount: amount, bill: plain(await billWithInvoice(target)) });
});

/** Counter payments (split up to five ways). Idempotency-Key required. */
posRouter.post('/pos/bill/pay', requirePermission('pos:operate'), async (req, res) => {
  const body = z.object({ target: targetSchema }).merge(collectPaymentSchema).parse(req.body);
  const target = await checkedTarget(body.target);
  const key = idempotencyKeyOf(req, true);
  const r = await idempotent(`pos-pay:${currentStaff().staffId}`, key, body, async () => {
    if (body.discount) await applyDiscount(target, body.discount, staffActor());
    const out = await collectPayments(target, body.payments, staffActor());
    return { status: 200, data: { ...out, bill: plain(await billWithInvoice(target)) } };
  });
  sendOk(res, r.data);
});

posRouter.post('/pos/bill/payment-link', requirePermission('pos:operate'), async (req, res) => {
  const target = await checkedTarget((req.body as { target?: unknown })?.target);
  sendOk(res, await createPaymentLink(target, staffActor()));
});

posRouter.post('/pos/payments/:id/check', requirePermission('pos:operate'), async (req, res) => {
  sendOk(res, await checkPaymentLink(idParam(req)));
});

posRouter.get('/pos/upi-qr', requirePermission('pos:operate'), async (req, res) => {
  const q = z.object({ branchId: cuid, amount: money, ref: z.string().trim().max(50).default('Payment') }).parse(req.query);
  await assertBranchAccess(q.branchId);
  sendOk(res, await upiQr(q.branchId, q.amount, q.ref));
});

/** Adds food to a booking's bill (sent to the kitchen once the session runs). */
posRouter.post('/pos/bookings/:id/food', requirePermission('pos:operate'), async (req, res) => {
  const body = addFoodSchema.parse(req.body);
  await checkedTarget({ bookingId: idParam(req) });
  sendOk(res, await addFoodToBooking(idParam(req), body.food, body.note, staffActor(), 'POS'));
});

// ------------------------------------------------------------------------------------------------ kitchen

posRouter.get('/kitchen', requirePermission('order:manage'), async (req, res) => {
  const q = kitchenListSchema.parse(req.query);
  const branchId = await resolveBranch(q.branchId);
  const recent = addMinutes(new Date(), -30);
  const orders = await db().order.findMany({
    where: { branchId, OR: [{ status: { in: [...KITCHEN_OPEN_STATUSES] } }, { status: { in: ['SERVED', 'CANCELLED'] }, updatedAt: { gte: recent }, confirmedAt: { not: null } }] },
    orderBy: { confirmedAt: 'asc' },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      source: true,
      notes: true,
      confirmedAt: true,
      preparingAt: true,
      readyAt: true,
      servedAt: true,
      cancelledAt: true,
      createdAt: true,
      orderItems: { select: { nameSnapshot: true, quantity: true } },
      booking: { select: { bookingNumber: true, customerName: true, station: { select: { name: true } } } },
      user: { select: { name: true } },
    },
  });
  sendOk(res, { branchId, serverTime: new Date().toISOString(), orders: plain(orders) });
});

posRouter.post('/orders/:id/action', requirePermission('order:manage'), async (req, res) => {
  const body = orderActionSchema.parse(req.body);
  const o = await db().order.findFirst({ where: { id: idParam(req) }, select: { branchId: true } });
  if (!o || !(await accessibleBranchIds()).includes(o.branchId)) throw new AppError('NOT_FOUND', 'Order not found');
  sendOk(res, await orderAction(idParam(req), body.action, staffActor(), body.reason));
});

// ------------------------------------------------------------------------------------------------ invoices

posRouter.get('/invoices', requirePermission('finance:view'), async (req, res) => {
  const q = invoiceListSchema.parse(req.query);
  const tz = requireTenant().timezone;
  const ids = await accessibleBranchIds();
  const where = {
    branchId: { in: ids },
    ...(q.from || q.to ? { issuedAt: { ...(q.from ? { gte: zonedDayRange(q.from, tz).start } : {}), ...(q.to ? { lt: zonedDayRange(q.to, tz).end } : {}) } } : {}),
    ...(q.q ? { OR: [{ invoiceNumber: { contains: q.q.toUpperCase() } }, { buyerName: { contains: q.q } }, { buyerPhone: { contains: q.q } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db().taxInvoice.findMany({ where, orderBy: { issuedAt: 'desc' }, skip: (q.page - 1) * 30, take: 30, select: { id: true, invoiceNumber: true, status: true, issuedAt: true, buyerName: true, buyerPhone: true, buyerGstin: true, subtotal: true, cgst: true, sgst: true, igst: true, total: true, cancelReason: true, bookingId: true, orderId: true } }),
    db().taxInvoice.count({ where }),
  ]);
  sendOk(res, plain(rows), { page: q.page, pageSize: 30, total });
});

posRouter.post('/invoices', requirePermission('pos:operate'), async (req, res) => {
  const body = z.object({ target: targetSchema }).merge(invoiceIssueSchema).parse(req.body);
  const target = await checkedTarget(body.target);
  const r = await issueInvoice(target, { ...(body.buyerName ? { buyerName: body.buyerName } : {}), ...(body.buyerGstin ? { buyerGstin: body.buyerGstin } : {}) }, staffActor());
  sendOk(res, r, undefined, r.created ? 201 : 200);
});

async function checkedInvoice(id: string) {
  const inv = await db().taxInvoice.findFirst({ where: { id }, select: { id: true, branchId: true, invoiceNumber: true } });
  if (!inv || !(await accessibleBranchIds()).includes(inv.branchId)) throw new AppError('NOT_FOUND', 'Invoice not found');
  return inv;
}

posRouter.get('/invoices/:id/pdf', requirePermission('pos:operate'), async (req, res) => {
  const inv = await checkedInvoice(idParam(req));
  const format = req.query.format === 'receipt' ? 'receipt' : 'a4';
  const pdf = await renderInvoicePdf(inv.id, format);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${inv.invoiceNumber}${format === 'receipt' ? '-receipt' : ''}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf);
});

posRouter.post('/invoices/:id/send', requirePermission('pos:operate'), async (req, res) => {
  const inv = await checkedInvoice(idParam(req));
  sendOk(res, await sendInvoice(inv.id));
});

posRouter.post('/invoices/:id/cancel', requirePermission('booking:refund'), async (req, res) => {
  const body = invoiceCancelSchema.parse(req.body);
  const inv = await checkedInvoice(idParam(req));
  await cancelInvoice(inv.id, body.reason);
  sendOk(res, { status: 'CANCELLED' });
});

// ------------------------------------------------------------------------------------------------ shifts & cash

posRouter.get('/shifts/me', requirePermission('shift:operate'), async (_req, res) => {
  sendOk(res, await myOpenShift(currentStaff().staffId));
});

posRouter.post('/shifts', requirePermission('shift:operate'), async (req, res) => {
  const body = shiftOpenSchema.parse(req.body);
  const id = await openShift(currentStaff().staffId, { branchId: body.branchId, openingCash: body.openingCash, ...(body.notes ? { notes: body.notes } : {}) });
  sendOk(res, await shiftSummary(id), undefined, 201);
});

posRouter.post('/shifts/me/cash', requirePermission('shift:operate'), async (req, res) => {
  const body = cashMovementSchema.parse(req.body);
  await cashMovement(currentStaff().staffId, { type: body.type, amount: body.amount, reason: body.reason, ...(body.expenseCategory ? { expenseCategory: body.expenseCategory } : {}) });
  sendOk(res, await myOpenShift(currentStaff().staffId));
});

posRouter.post('/shifts/me/close', requirePermission('shift:operate'), async (req, res) => {
  const body = shiftCloseSchema.parse(req.body);
  const s = await db().staffShift.findFirst({ where: { staffId: currentStaff().staffId, status: 'OPEN' }, select: { id: true } });
  if (!s) throw new AppError('CONFLICT', 'You have no open shift');
  sendOk(res, await closeShift(s.id, currentStaff().staffId, { countedCash: body.countedCash, ...(body.notes ? { notes: body.notes } : {}) }));
});

/** A manager closes someone else's shift (e.g. they left without closing). */
posRouter.post('/shifts/:id/close', requirePermission('finance:view'), requirePermission('shift:operate'), async (req, res) => {
  const body = shiftCloseSchema.parse(req.body);
  sendOk(res, await closeShift(idParam(req), currentStaff().staffId, { countedCash: body.countedCash, ...(body.notes ? { notes: body.notes } : {}) }));
});

posRouter.get('/shifts', requirePermission('finance:view'), async (req, res) => {
  const q = shiftListSchema.parse(req.query);
  const ids = await accessibleBranchIds();
  const tz = requireTenant().timezone;
  const rows = await db().staffShift.findMany({
    where: { branchId: q.branchId && ids.includes(q.branchId) ? q.branchId : { in: ids }, ...(q.staffId ? { staffId: q.staffId } : {}), ...(q.from ? { openedAt: { gte: new Date(`${q.from}T00:00:00Z`) } } : {}) },
    orderBy: { openedAt: 'desc' },
    take: 100,
    include: { staff: { select: { user: { select: { name: true } } } }, branch: { select: { name: true } } },
  });
  sendOk(res, rows.map((s) => ({ id: s.id, status: s.status, staff: s.staff.user.name, branch: s.branch.name, date: localIsoDate(s.openedAt, tz), openedAt: s.openedAt, closedAt: s.closedAt, openingCash: s.openingCash.toFixed(2), expectedCash: s.expectedClosingCash?.toFixed(2) ?? null, countedCash: s.actualClosingCash?.toFixed(2) ?? null, variance: s.variance?.toFixed(2) ?? null })));
});

posRouter.get('/shifts/:id', requirePermission('finance:view'), async (req, res) => {
  const s = await shiftSummary(idParam(req));
  await assertBranchAccess(s.branch.id);
  sendOk(res, plain(s));
});

posRouter.get('/attendance', requirePermission('staff:manage'), async (req, res) => {
  const q = attendanceListSchema.parse(req.query);
  const rows = await db().staffAttendance.findMany({
    where: { date: { gte: new Date(`${q.from}T00:00:00Z`), lte: new Date(`${q.to}T00:00:00Z`) }, ...(q.branchId ? { branchId: q.branchId } : {}) },
    orderBy: [{ date: 'desc' }],
    include: { staff: { select: { role: true, user: { select: { name: true } } } }, branch: { select: { name: true } } },
  });
  sendOk(res, rows.map((a) => ({ id: a.id, date: a.date.toISOString().slice(0, 10), status: a.status, staffId: a.staffId, staff: a.staff.user.name, role: a.staff.role, branch: a.branch.name, clockInAt: a.clockInAt, clockOutAt: a.clockOutAt, notes: a.notes })));
});

posRouter.put('/attendance', requirePermission('staff:manage'), async (req, res) => {
  const body = attendanceSchema.parse(req.body);
  await assertBranchAccess(body.branchId);
  const staff = await db().staff.findFirst({ where: { id: body.staffId }, select: { id: true } });
  if (!staff) throw new AppError('NOT_FOUND', 'Staff member not found');
  const date = new Date(`${body.date}T00:00:00Z`);
  const existing = await db().staffAttendance.findFirst({ where: { staffId: body.staffId, date } });
  const row = existing
    ? await db().staffAttendance.update({ where: { id: existing.id }, data: { status: body.status, branchId: body.branchId, notes: body.notes ?? null } })
    : await db().staffAttendance.create({ data: { tenantId: requireTenantId(), staffId: body.staffId, branchId: body.branchId, date, status: body.status, notes: body.notes ?? null } });
  await audit({ action: 'attendance.saved', entityType: 'staff_attendance', entityId: row.id, after: { date: body.date, status: body.status } });
  sendOk(res, { id: row.id });
});

// ------------------------------------------------------------------------------------------------ reports

posRouter.get('/reports/day-close', requirePermission('finance:view'), async (req, res) => {
  const q = z.object({ date: isoDate.optional(), branchId: cuid.optional() }).parse(req.query);
  const ids = await accessibleBranchIds();
  if (q.branchId && !ids.includes(q.branchId)) throw new AppError('NOT_FOUND', 'Branch not found');
  sendOk(res, await dayClose(q.date ?? localIsoDate(new Date(), requireTenant().timezone), ids, q.branchId));
});

posRouter.get('/reports/gst', requirePermission('finance:view'), async (req, res) => {
  const q = z.object({ from: isoDate, to: isoDate, format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
  const r = await gstReport(q.from, q.to, await accessibleBranchIds());
  if (q.format === 'csv') {
    if (!currentStaff().permissions.includes('report:export')) throw new AppError('FORBIDDEN', 'You cannot export reports');
    await audit({ action: 'report.exported', entityType: 'report', after: { report: 'gst', from: q.from, to: q.to } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="gst-invoices-${q.from}-to-${q.to}.csv"`);
    res.send(`\uFEFF${gstCsv(r)}`);
    return;
  }
  sendOk(res, r);
});

// ------------------------------------------------------------------------------------------------ calendar

posRouter.get('/calendar', requirePermission('booking:view'), async (req, res) => {
  const q = calendarQuerySchema.parse(req.query);
  const branchId = await resolveBranch(q.branchId);
  const ids = await accessibleBranchIds();
  const branches = await db().branch.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });
  sendOk(res, { ...(plain(await calendar(branchId, q.from, q.days)) as object), branches });
});

posRouter.post('/bookings/:id/reschedule', requirePermission('booking:manage'), async (req, res) => {
  const body = rescheduleSchema.parse(req.body);
  sendOk(res, await reschedule(idParam(req), body, staffActor(), await accessibleBranchIds()));
});

import {
  addDaysIso,
  addMinutes,
  addMoney,
  advanceAmount,
  compareMoney,
  couponDiscount,
  loyaltyRedemption,
  mulMoney,
  percentOf,
  quoteSession,
  subtractMoney,
  validateDuration,
  zonedParts,
  zonedTimeToUtc,
  type PricingRuleInput,
  type Quote,
} from '@gcs/shared';
import type { BookingQuoteInput } from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { requireTenant } from '../../tenancy/context.js';
import type { tenantDb } from '../../tenancy/tenant-db.js';
import { withinOpeningHours } from './availability.js';
import { assertPlayersPriced, loadPriceList } from './price-list.js';

/**
 * Server-side booking quote — the only place a booking price is computed. The checkout page shows it,
 * and reservation recomputes it inside the transaction; nothing the browser sends about money is trusted.
 */

type Db = ReturnType<typeof tenantDb>;
type Hours = Record<string, Array<{ open: string; close: string }>>;

export interface FoodLine {
  menuItemId: string;
  name: string;
  unitPrice: string;
  quantity: number;
  taxRatePercent: string;
  lineTotal: string;
}

export type CouponState =
  | { status: 'NONE' }
  | { status: 'APPLIED'; code: string; couponId: string; discount: string; description: string | null }
  | { status: 'INVALID'; code: string; message: string };

export interface BookingQuote {
  stationId: string;
  branchId: string;
  stationName: string;
  consoleType: string;
  startAt: string;
  endAt: string;
  durationMinutes: number;
  players: number;
  session: Quote;
  sessionSubtotal: string;
  food: FoodLine[];
  foodSubtotal: string;
  subtotal: string;
  membershipDiscount: string;
  membershipName: string | null;
  /** Active membership: included hours available and how many minutes of this session they cover. */
  membership: { id: string; name: string; hoursRemaining: string; availableMinutes: number; minutesCovered: number; hoursValue: string; discountPercent: string } | null;
  coupon: CouponState;
  couponDiscount: string;
  loyalty: { available: number; requested: number; redeemed: number; discount: string; pointValue: string };
  total: string;
  advancePercent: number;
  advanceRequired: string;
  /** Payable later at the cafe (total − advance). */
  payAtCafe: string;
}

const M0 = '0.00';

/** Booking-rule checks shared by quote, reserve and staff bookings. Returns the UTC range. */
export function checkSlotRules(input: { date: string; startMinute: number; durationMinutes: number }, now: Date, opts: { staff?: boolean } = {}) {
  const tenant = requireTenant();
  const rules = tenant.booking;
  const err = validateDuration(input.durationMinutes, { incrementMinutes: rules.slotIncrementMinutes, minMinutes: rules.minBookingMinutes, maxMinutes: rules.maxBookingMinutes });
  if (err) throw new AppError('VALIDATION_FAILED', err, [{ path: 'durationMinutes', message: err }]);
  if (input.startMinute % rules.slotIncrementMinutes !== 0) throw new AppError('VALIDATION_FAILED', `Start times are every ${rules.slotIncrementMinutes} minutes`, [{ path: 'startMinute', message: 'Off the grid' }]);
  const startAt = zonedTimeToUtc(input.date, input.startMinute, tenant.timezone);
  const endAt = addMinutes(startAt, input.durationMinutes);
  // Staff may book a walk-in for the current slot; customers must book a future start.
  const earliest = opts.staff ? addMinutes(now, -rules.slotIncrementMinutes) : now;
  if (startAt <= earliest) throw new AppError('VALIDATION_FAILED', 'Choose a time in the future', [{ path: 'startMinute', message: 'In the past' }]);
  if (startAt > addMinutes(now, rules.maxAdvanceDays * 1440 + 1440)) throw new AppError('VALIDATION_FAILED', `Bookings open up to ${rules.maxAdvanceDays} days ahead`);
  return { startAt, endAt };
}

/** Loads a bookable station and verifies capacity, opening hours and maintenance. */
export async function loadBookableStation(db: Db, stationId: string, players: number, startAt: Date, endAt: Date) {
  const tenant = requireTenant();
  const station = await db.station.findFirst({ where: { id: stationId, isActive: true, branch: { isActive: true } }, include: { branch: { select: { id: true, name: true, openingHours: true } } } });
  if (!station) throw new AppError('NOT_FOUND', 'Station not found');
  if (station.status !== 'ACTIVE') throw new AppError('CONFLICT', 'This station is not available right now');
  // How many may play is set by the price list (a group size needs a price), not the setup's own player count.
  assertPlayersPriced(await loadPriceList(db), players);
  const local = zonedParts(startAt, tenant.timezone);
  const minutes = (endAt.getTime() - startAt.getTime()) / 60_000;
  if (!withinOpeningHours(station.branch.openingHours as Hours, local.weekday, local.minuteOfDay, local.minuteOfDay + minutes)) {
    throw new AppError('VALIDATION_FAILED', 'The cafe is closed for part of that time', [{ path: 'startMinute', message: 'Outside opening hours' }]);
  }
  const maintenance = await db.stationMaintenance.findFirst({ where: { stationId, resolvedAt: null, startsAt: { lt: endAt }, OR: [{ endsAt: null }, { endsAt: { gt: startAt } }] } });
  if (maintenance) throw new AppError('CONFLICT', 'This station is under maintenance at that time');
  return station;
}

/** Session price for a station and time range (price list, else pricing rules; tenant timezone). */
export async function priceSession(db: Db, station: { id: string; branchId: string; consoleType: string; basePricePerHour: { toFixed(n: number): string } }, startAt: Date, durationMinutes: number, players: number): Promise<Quote> {
  const tenant = requireTenant();
  const day = zonedParts(startAt, tenant.timezone).isoDate;
  const [rules, holidays, priceList] = await Promise.all([
    db.pricingRule.findMany({ where: { isActive: true } }),
    db.holiday.findMany({ where: { date: { gte: new Date(`${addDaysIso(day, -1)}T00:00:00Z`), lte: new Date(`${addDaysIso(day, 1)}T00:00:00Z`) } } }),
    loadPriceList(db),
  ]);
  const ruleInputs: PricingRuleInput[] = rules.map((r) => ({ ...r, pricePerHour: r.pricePerHour.toFixed(2), extraPlayerPerHour: r.extraPlayerPerHour?.toFixed(2) ?? null }));
  return quoteSession({
    priceList,
    station: { id: station.id, branchId: station.branchId, consoleType: station.consoleType as never, basePricePerHour: station.basePricePerHour.toFixed(2) },
    rules: ruleInputs,
    holidays: holidays.map((h) => ({ date: h.date.toISOString().slice(0, 10), branchId: h.branchId })),
    startAt,
    durationMinutes,
    players,
    timeZone: tenant.timezone,
  });
}

export async function foodLines(db: Db, lines: BookingQuoteInput['food']): Promise<FoodLine[]> {
  if (!lines.length) return [];
  const merged = new Map<string, number>();
  for (const l of lines) merged.set(l.menuItemId, (merged.get(l.menuItemId) ?? 0) + l.quantity);
  const items = await db.menuItem.findMany({ where: { id: { in: [...merged.keys()] }, isActive: true, category: { isActive: true } } });
  return [...merged].map(([id, quantity]) => {
    const item = items.find((i) => i.id === id);
    if (!item || !item.isAvailable) throw new AppError('VALIDATION_FAILED', 'An item in your order is not available', [{ path: 'food', message: id }]);
    if (item.trackInventory && item.stockQuantity < quantity) throw new AppError('CONFLICT', `Only ${item.stockQuantity} × ${item.name} left`);
    const unitPrice = item.price.toFixed(2);
    return { menuItemId: id, name: item.name, unitPrice, quantity, taxRatePercent: item.taxRatePercent.toFixed(2), lineTotal: mulMoney(unitPrice, BigInt(quantity)) };
  });
}

async function evaluateCoupon(db: Db, code: string, userId: string, amounts: { session: string; food: string }, now: Date): Promise<CouponState> {
  const invalid = (message: string): CouponState => ({ status: 'INVALID', code, message });
  const c = await db.coupon.findFirst({ where: { code } });
  if (!c || !c.isActive) return invalid('This code is not valid');
  if (c.userId && c.userId !== userId) return invalid('This code is not valid'); // personal offer for someone else
  if (c.validFrom && now < c.validFrom) return invalid('This code is not active yet');
  if (c.validTo && now > c.validTo) return invalid('This code has expired');
  if (c.usageLimit !== null && c.usedCount >= c.usageLimit) return invalid('This code has been fully used');
  if (c.perUserLimit !== null) {
    const mine = await db.couponRedemption.count({ where: { couponId: c.id, userId } });
    if (mine >= c.perUserLimit) return invalid('You have already used this code');
  }
  if (c.firstBookingOnly) {
    const previous = await db.booking.count({ where: { userId, status: { in: ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] } } });
    if (previous > 0) return invalid('This code is for your first booking only');
  }
  const eligible = c.scope === 'BOOKING' ? amounts.session : c.scope === 'FOOD' ? amounts.food : addMoney(amounts.session, amounts.food);
  if (compareMoney(eligible, M0) <= 0) return invalid(c.scope === 'FOOD' ? 'Add food to use this code' : 'Nothing to apply this code to');
  const r = couponDiscount({ type: c.type, value: c.value.toFixed(2), maxDiscount: c.maxDiscount?.toFixed(2) ?? null, minOrderAmount: c.minOrderAmount?.toFixed(2) ?? null }, eligible);
  if (!r.ok) return invalid(`Spend at least ₹${c.minOrderAmount!.toFixed(2).replace(/\.00$/, '')} to use this code`);
  return { status: 'APPLIED', code: c.code, couponId: c.id, discount: r.discount, description: c.description };
}

export async function buildQuote(db: Db, input: BookingQuoteInput, userId: string | null, now = new Date(), opts: { staff?: boolean } = {}): Promise<BookingQuote> {
  const tenant = requireTenant();
  const { startAt, endAt } = checkSlotRules(input, now, opts);
  const station = await loadBookableStation(db, input.stationId, input.players, startAt, endAt);
  const session = await priceSession(db, station, startAt, input.durationMinutes, input.players);
  const food = await foodLines(db, input.food);
  const foodSubtotal = food.length ? addMoney(...food.map((f) => f.lineTotal)) : M0;

  // Active membership discount (on the gaming session only).
  let membershipDiscount = M0;
  let membershipName: string | null = null;
  let membership: BookingQuote['membership'] = null;
  let user: { loyaltyPoints: number } | null = null;
  if (userId) {
    const [running, u] = await Promise.all([
      // Game pass hours are counted and used by staff only (the counter takes the money and the hours); a customer's
      // own online booking never touches the pass.
      db.userMembership.findMany({ where: { userId, status: 'ACTIVE', startsAt: { lte: now }, endsAt: { gt: now }, ...(opts.staff ? {} : { membershipPlan: { isGamePass: false } }) }, include: { membershipPlan: { select: { name: true, discountPercent: true } } }, orderBy: { endsAt: 'asc' } }),
      db.user.findFirst({ where: { id: userId }, select: { loyaltyPoints: true } }),
    ]);
    user = u;
    // A customer can hold a membership and a game pass at once: hours are used from the one that still has hours
    // (ending soonest first); with no hours left anywhere, the membership's discount (if any) still applies.
    const m = running.find((r) => Number(r.hoursRemaining.toFixed(2)) > 0) ?? running.find((r) => Number(r.membershipPlan.discountPercent) > 0) ?? running[0];
    if (m) {
      // Included hours (prepaid gaming hours) cover whole 15-minute blocks of the session, valued at its own price;
      // the plan's percentage discount applies to the rest.
      const availableMinutes = Math.floor((Number(m.hoursRemaining.toFixed(2)) * 60) / 15) * 15;
      const minutesCovered = input.useMembershipHours ? Math.min(availableMinutes, input.durationMinutes) : 0;
      const hoursValue = minutesCovered ? mulMoney(session.subtotal, BigInt(minutesCovered), BigInt(input.durationMinutes)) : M0;
      const percent = Number(m.membershipPlan.discountPercent) > 0 ? percentOf(subtractMoney(session.subtotal, hoursValue), m.membershipPlan.discountPercent.toFixed(2)) : M0;
      membershipDiscount = addMoney(hoursValue, percent);
      if (compareMoney(membershipDiscount, M0) > 0 || availableMinutes > 0) membershipName = m.membershipPlan.name;
      membership = { id: m.id, name: m.membershipPlan.name, hoursRemaining: m.hoursRemaining.toFixed(2), availableMinutes, minutesCovered, hoursValue, discountPercent: m.membershipPlan.discountPercent.toFixed(2) };
    }
  }
  const sessionAfterMembership = subtractMoney(session.subtotal, membershipDiscount);

  const coupon: CouponState = input.couponCode && userId ? await evaluateCoupon(db, input.couponCode, userId, { session: sessionAfterMembership, food: foodSubtotal }, now) : { status: 'NONE' };
  const couponOff = coupon.status === 'APPLIED' ? coupon.discount : M0;

  const beforePoints = subtractMoney(addMoney(sessionAfterMembership, foodSubtotal), couponOff);
  const pointValue = tenant.loyalty.pointValue;
  const redemption = loyaltyRedemption(input.redeemPoints, user?.loyaltyPoints ?? 0, pointValue, beforePoints);
  const total = subtractMoney(beforePoints, redemption.discount);
  const advanceRequired = advanceAmount(total, tenant.booking.advancePaymentPercent);

  return {
    stationId: station.id,
    branchId: station.branchId,
    stationName: station.name,
    consoleType: station.consoleType,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    durationMinutes: input.durationMinutes,
    players: input.players,
    session,
    sessionSubtotal: session.subtotal,
    food,
    foodSubtotal,
    subtotal: addMoney(session.subtotal, foodSubtotal),
    membershipDiscount,
    membershipName,
    membership,
    coupon,
    couponDiscount: couponOff,
    loyalty: { available: user?.loyaltyPoints ?? 0, requested: input.redeemPoints, redeemed: redemption.points, discount: redemption.discount, pointValue },
    total,
    advancePercent: tenant.booking.advancePaymentPercent,
    advanceRequired,
    payAtCafe: subtractMoney(total, advanceRequired),
  };
}

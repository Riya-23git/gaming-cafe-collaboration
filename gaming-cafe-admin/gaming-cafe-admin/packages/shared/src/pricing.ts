import { addMinutes, ATOMIC_SLOT_MINUTES, zonedParts } from './slots.js';
import { fromPaise, priceForMinutes, toPaise } from './money.js';

/**
 * Pricing engine (pure). Used by the admin price preview now and by the booking engine in Phase 5.
 *
 * A session is priced per 15-minute atomic slot in the tenant timezone, so a booking that crosses a
 * peak/off-peak boundary or midnight is prorated correctly. For each slot the best matching rule wins:
 *   1. highest `priority`, then 2. most specific (station > branch > console > day type > narrower window).
 * No matching rule → the station's base hourly price.
 * Player pricing: hourly = pricePerHour + (players − includedPlayers) × extraPlayerPerHour,
 * where includedPlayers = rule.minPlayers ?? 1.
 */
export type DayType = 'ANY' | 'WEEKDAY' | 'WEEKEND' | 'HOLIDAY';

export interface PricingRuleInput {
  id: string;
  name: string;
  branchId: string | null;
  stationId: string | null;
  consoleType: string | null;
  dayType: DayType;
  startMinute: number;
  endMinute: number;
  minPlayers: number | null;
  maxPlayers: number | null;
  pricePerHour: string;
  extraPlayerPerHour: string | null;
  priority: number;
  validFrom: Date | null;
  validTo: Date | null;
  isActive: boolean;
}

export interface PricedStation {
  id: string;
  branchId: string;
  consoleType: string;
  basePricePerHour: string;
}

export interface HolidayInput {
  date: string; // YYYY-MM-DD (tenant local)
  branchId: string | null;
}

export interface QuoteInput {
  station: PricedStation;
  rules: PricingRuleInput[];
  holidays: HolidayInput[];
  startAt: Date;
  durationMinutes: number;
  players: number;
  timeZone: string;
}

export interface QuoteSegment {
  from: Date;
  to: Date;
  minutes: number;
  hourlyRate: string;
  ruleId: string | null;
  ruleName: string;
  amount: string;
}

export interface Quote {
  subtotal: string;
  segments: QuoteSegment[];
}

function specificity(r: PricingRuleInput): number {
  return (r.stationId ? 1000 : 0) + (r.branchId ? 100 : 0) + (r.consoleType ? 10 : 0) + (r.dayType !== 'ANY' ? 5 : 0) + (1440 - (r.endMinute - r.startMinute)) / 1440;
}

export function ruleMatches(
  r: PricingRuleInput,
  ctx: { station: PricedStation; at: Date; minuteOfDay: number; weekday: number; isHoliday: boolean; players: number },
): boolean {
  if (!r.isActive) return false;
  if (r.validFrom && ctx.at < r.validFrom) return false;
  if (r.validTo && ctx.at >= r.validTo) return false;
  if (r.stationId && r.stationId !== ctx.station.id) return false;
  if (r.branchId && r.branchId !== ctx.station.branchId) return false;
  if (r.consoleType && r.consoleType !== ctx.station.consoleType) return false;
  if (ctx.minuteOfDay < r.startMinute || ctx.minuteOfDay >= r.endMinute) return false;
  if (r.minPlayers !== null && ctx.players < r.minPlayers) return false;
  if (r.maxPlayers !== null && ctx.players > r.maxPlayers) return false;
  const weekend = ctx.weekday === 0 || ctx.weekday === 6;
  switch (r.dayType) {
    case 'ANY':
      return true;
    case 'HOLIDAY':
      return ctx.isHoliday;
    case 'WEEKEND':
      return weekend;
    case 'WEEKDAY':
      return !weekend;
  }
}

export function hourlyRateFor(rule: PricingRuleInput | null, station: PricedStation, players: number): string {
  if (!rule) return fromPaise(toPaise(station.basePricePerHour));
  const included = rule.minPlayers ?? 1;
  const extra = rule.extraPlayerPerHour ? toPaise(rule.extraPlayerPerHour) * BigInt(Math.max(0, players - included)) : 0n;
  return fromPaise(toPaise(rule.pricePerHour) + extra);
}

export function pickRule(rules: PricingRuleInput[], ctx: Parameters<typeof ruleMatches>[1]): PricingRuleInput | null {
  let best: PricingRuleInput | null = null;
  for (const r of rules) {
    if (!ruleMatches(r, ctx)) continue;
    if (!best || r.priority > best.priority || (r.priority === best.priority && specificity(r) > specificity(best))) best = r;
  }
  return best;
}

export function quoteSession(input: QuoteInput): Quote {
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes <= 0 || input.durationMinutes % ATOMIC_SLOT_MINUTES !== 0) {
    throw new RangeError('durationMinutes must be a positive multiple of 15');
  }
  if (!Number.isInteger(input.players) || input.players < 1) throw new RangeError('players must be ≥ 1');
  const segments: QuoteSegment[] = [];
  for (let m = 0; m < input.durationMinutes; m += ATOMIC_SLOT_MINUTES) {
    const at = addMinutes(input.startAt, m);
    const local = zonedParts(at, input.timeZone);
    const isHoliday = input.holidays.some((h) => h.date === local.isoDate && (h.branchId === null || h.branchId === input.station.branchId));
    const rule = pickRule(input.rules, { station: input.station, at, minuteOfDay: local.minuteOfDay, weekday: local.weekday, isHoliday, players: input.players });
    const rate = hourlyRateFor(rule, input.station, input.players);
    const last = segments[segments.length - 1];
    if (last && last.hourlyRate === rate && last.ruleId === (rule?.id ?? null)) {
      last.to = addMinutes(at, ATOMIC_SLOT_MINUTES);
      last.minutes += ATOMIC_SLOT_MINUTES;
    } else {
      segments.push({ from: at, to: addMinutes(at, ATOMIC_SLOT_MINUTES), minutes: ATOMIC_SLOT_MINUTES, hourlyRate: rate, ruleId: rule?.id ?? null, ruleName: rule?.name ?? 'Base price', amount: '0.00' });
    }
  }
  let total = 0n;
  for (const s of segments) {
    s.amount = priceForMinutes(s.hourlyRate, s.minutes);
    total += toPaise(s.amount);
  }
  return { subtotal: fromPaise(total), segments };
}

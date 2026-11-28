/**
 * Money helpers. All arithmetic is done on integer paise (bigint) — never floats.
 * Values cross API / DB boundaries as decimal strings with exactly 2 fraction digits ("1499.00").
 */
export type Paise = bigint;

const MONEY_RE = /^-?\d{1,10}(\.\d{1,2})?$/;

export function toPaise(value: string | number | { toString(): string }): Paise {
  const str = typeof value === 'number' ? numberToFixedString(value) : value.toString().trim();
  if (!MONEY_RE.test(str)) throw new RangeError(`Invalid money value: ${str}`);
  const negative = str.startsWith('-');
  const [whole = '0', frac = ''] = (negative ? str.slice(1) : str).split('.');
  const paise = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  return negative ? -paise : paise;
}

function numberToFixedString(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError('Money must be finite');
  // Only integers (rupees) are accepted from numbers to avoid binary-float surprises.
  if (!Number.isInteger(n)) throw new RangeError('Pass fractional money as a string, not a float');
  return n.toString();
}

export function fromPaise(paise: Paise): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function addMoney(...values: string[]): string {
  return fromPaise(values.reduce<Paise>((acc, v) => acc + toPaise(v), 0n));
}

export function subtractMoney(a: string, b: string): string {
  return fromPaise(toPaise(a) - toPaise(b));
}

/** Multiply money by a rational factor (numerator/denominator) with banker-safe half-up rounding. */
export function mulMoney(value: string, numerator: bigint, denominator: bigint = 1n): string {
  if (denominator === 0n) throw new RangeError('Division by zero');
  const p = toPaise(value) * numerator;
  return fromPaise(roundHalfUpDiv(p, denominator));
}

/** Percentage of an amount, e.g. percentOf("999.00", "18") → "179.82". Percent may have 2 decimals. */
export function percentOf(value: string, percent: string): string {
  const pct = toPaise(percent); // percent × 100 as integer
  return fromPaise(roundHalfUpDiv(toPaise(value) * pct, 10_000n));
}

/** Hourly rate × minutes, rounded half-up to the paisa. */
export function priceForMinutes(hourlyRate: string, minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0) throw new RangeError('minutes must be a non-negative integer');
  return fromPaise(roundHalfUpDiv(toPaise(hourlyRate) * BigInt(minutes), 60n));
}

export function compareMoney(a: string, b: string): -1 | 0 | 1 {
  const d = toPaise(a) - toPaise(b);
  return d === 0n ? 0 : d < 0n ? -1 : 1;
}

export function minMoney(a: string, b: string): string {
  return compareMoney(a, b) <= 0 ? fromPaise(toPaise(a)) : fromPaise(toPaise(b));
}

export function formatINR(value: string, locale = 'en-IN'): string {
  const paise = toPaise(value);
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, '0');
  // Indian digit grouping (12,34,567) without converting to float
  const grouped = whole.length <= 3 ? whole : `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
  void locale;
  return `${negative ? '-' : ''}₹${grouped}.${frac}`;
}

function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (n * 2n + d) / (2n * d);
  return negative ? -q : q;
}

import { fromPaise, toPaise } from './money.js';

/**
 * GST for invoices. Prices on the platform are GST-inclusive (what the customer sees is what they pay), so
 * tax is *extracted*: taxable = gross × 100 / (100 + rate), rounded to the paisa; tax = gross − taxable.
 * Intra-state supplies split tax into CGST + SGST (SGST takes the odd paisa); inter-state (a registered
 * buyer in another state) is IGST. All arithmetic is in integer paise.
 */

/** GST state codes (first two digits of a GSTIN). */
export const GST_STATE_CODES: Readonly<Record<string, string>> = {
  'jammu and kashmir': '01',
  'himachal pradesh': '02',
  punjab: '03',
  chandigarh: '04',
  uttarakhand: '05',
  haryana: '06',
  delhi: '07',
  rajasthan: '08',
  'uttar pradesh': '09',
  bihar: '10',
  sikkim: '11',
  'arunachal pradesh': '12',
  nagaland: '13',
  manipur: '14',
  mizoram: '15',
  tripura: '16',
  meghalaya: '17',
  assam: '18',
  'west bengal': '19',
  jharkhand: '20',
  odisha: '21',
  chhattisgarh: '22',
  'madhya pradesh': '23',
  gujarat: '24',
  'dadra and nagar haveli and daman and diu': '26',
  maharashtra: '27',
  karnataka: '29',
  goa: '30',
  lakshadweep: '31',
  kerala: '32',
  'tamil nadu': '33',
  puducherry: '34',
  'andaman and nicobar islands': '35',
  telangana: '36',
  'andhra pradesh': '37',
  ladakh: '38',
};

export function stateCodeFor(stateName: string): string | null {
  const key = stateName.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  return GST_STATE_CODES[key] ?? (key === 'new delhi' || key === 'nct of delhi' ? '07' : key === 'pondicherry' ? '34' : key === 'orissa' ? '21' : null);
}

export interface TaxSplit {
  taxable: string;
  tax: string;
  cgst: string;
  sgst: string;
  igst: string;
}

/** Extracts GST from a tax-inclusive gross amount. */
export function extractGst(gross: string, ratePercent: string, interState = false): TaxSplit {
  const g = toPaise(gross);
  const rateBp = toPaise(ratePercent); // rate × 100, e.g. 18.00% → 1800n
  if (g < 0n) throw new RangeError('gross must not be negative');
  if (rateBp < 0n || rateBp > 10_000n) throw new RangeError('rate must be between 0 and 100');
  // taxable = g × 10000 / (10000 + rateBp), half-up
  const den = 10_000n + rateBp;
  const taxable = (g * 10_000n * 2n + den) / (den * 2n);
  const tax = g - taxable;
  if (interState) return { taxable: fromPaise(taxable), tax: fromPaise(tax), cgst: '0.00', sgst: '0.00', igst: fromPaise(tax) };
  const cgst = tax / 2n;
  return { taxable: fromPaise(taxable), tax: fromPaise(tax), cgst: fromPaise(cgst), sgst: fromPaise(tax - cgst), igst: '0.00' };
}

/**
 * Spreads a bill-level discount across lines in proportion to their amounts (largest-remainder, so the parts
 * add up exactly). Returns the discount for each line, in order.
 */
export function allocateDiscount(lineAmounts: string[], discount: string): string[] {
  const amounts = lineAmounts.map((a) => toPaise(a));
  const total = amounts.reduce((s, a) => s + a, 0n);
  const d = toPaise(discount);
  if (d < 0n) throw new RangeError('discount must not be negative');
  if (d > total) throw new RangeError('discount exceeds the bill');
  if (total === 0n || d === 0n) return amounts.map(() => '0.00');
  const base = amounts.map((a) => (a * d) / total);
  let left = d - base.reduce((s, a) => s + a, 0n);
  const order = amounts.map((a, i) => ({ i, rem: (a * d) % total })).sort((x, y) => (y.rem > x.rem ? 1 : y.rem < x.rem ? -1 : x.i - y.i));
  for (const { i } of order) {
    if (left === 0n) break;
    if (base[i]! < amounts[i]!) {
      base[i]! += 1n;
      left -= 1n;
    }
  }
  return base.map((p) => fromPaise(p));
}

export interface InvoiceLineInput {
  description: string;
  sac: string;
  quantity: number;
  /** Tax-inclusive line amount before the bill discount. */
  amount: string;
  ratePercent: string;
}

export interface InvoiceLine extends InvoiceLineInput, TaxSplit {
  discount: string;
  /** amount − discount (tax-inclusive). */
  total: string;
}

export interface InvoiceTotals {
  lines: InvoiceLine[];
  gross: string;
  discount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  /** Tax per rate, for the invoice footer and GST returns. */
  byRate: Array<{ ratePercent: string; taxable: string; cgst: string; sgst: string; igst: string }>;
}

/**
 * Builds invoice totals. `registered = false` (the cafe has no GSTIN) produces a bill of supply: no tax
 * is charged or shown, everything is taxable value.
 */
export function computeInvoice(input: InvoiceLineInput[], discount: string, opts: { registered: boolean; interState: boolean }): InvoiceTotals {
  const discounts = allocateDiscount(
    input.map((l) => l.amount),
    discount,
  );
  const lines: InvoiceLine[] = input.map((l, i) => {
    const total = fromPaise(toPaise(l.amount) - toPaise(discounts[i]!));
    const split = opts.registered ? extractGst(total, l.ratePercent, opts.interState) : { taxable: total, tax: '0.00', cgst: '0.00', sgst: '0.00', igst: '0.00' };
    return { ...l, ratePercent: opts.registered ? l.ratePercent : '0.00', discount: discounts[i]!, total, ...split };
  });
  const sum = (pick: (l: InvoiceLine) => string, rows: InvoiceLine[] = lines) => fromPaise(rows.reduce((s, l) => s + toPaise(pick(l)), 0n));
  const rates = [...new Set(lines.map((l) => l.ratePercent))].sort((a, b) => Number(toPaise(a) - toPaise(b)));
  return {
    lines,
    gross: sum((l) => l.amount),
    discount: sum((l) => l.discount),
    taxable: sum((l) => l.taxable),
    cgst: sum((l) => l.cgst),
    sgst: sum((l) => l.sgst),
    igst: sum((l) => l.igst),
    total: sum((l) => l.total),
    byRate: rates.map((r) => {
      const rows = lines.filter((l) => l.ratePercent === r);
      return { ratePercent: r, taxable: sum((l) => l.taxable, rows), cgst: sum((l) => l.cgst, rows), sgst: sum((l) => l.sgst, rows), igst: sum((l) => l.igst, rows) };
    }),
  };
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
    n %= 100;
  }
  if (n >= 20) {
    parts.push(TENS[Math.floor(n / 10)]! + (n % 10 ? ` ${ONES[n % 10]}` : ''));
  } else if (n > 0) parts.push(ONES[n]!);
  return parts.join(' ');
}

/** Amount in words, Indian numbering (lakh, crore), as printed on Indian invoices. */
export function amountInWords(amount: string): string {
  const p = toPaise(amount);
  if (p < 0n) throw new RangeError('amount must not be negative');
  let rupees = Number(p / 100n);
  const paise = Number(p % 100n);
  const out: string[] = [];
  const crore = Math.floor(rupees / 10_000_000);
  rupees %= 10_000_000;
  const lakh = Math.floor(rupees / 100_000);
  rupees %= 100_000;
  const thousand = Math.floor(rupees / 1000);
  rupees %= 1000;
  if (crore) out.push(`${amountInWordsInt(crore)} Crore`);
  if (lakh) out.push(`${below1000(lakh)} Lakh`);
  if (thousand) out.push(`${below1000(thousand)} Thousand`);
  if (rupees) out.push(below1000(rupees));
  const words = out.length ? `Rupees ${out.join(' ')}` : 'Rupees Zero';
  return paise ? `${words} and ${below1000(paise)} Paise Only` : `${words} Only`;
}

function amountInWordsInt(n: number): string {
  return amountInWords(String(n)).replace(/^Rupees /, '').replace(/ Only$/, '');
}

/** Indian financial year label for a date in the tenant's zone: April–March, e.g. "2526" for FY 2025-26. */
export function financialYearCode(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
}

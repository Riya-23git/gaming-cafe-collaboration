/**
 * CSV for exports opened in spreadsheets: every cell quoted; text that a spreadsheet would treat as a formula
 * (=, +, -, @, tab, CR at the start) is prefixed with an apostrophe (CSV injection), numbers are left alone.
 * Starts with a UTF-8 BOM so Excel shows ₹ and Tamil names correctly.
 */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function csvTable(head: string[], rows: unknown[][]): string {
  return `\uFEFF${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

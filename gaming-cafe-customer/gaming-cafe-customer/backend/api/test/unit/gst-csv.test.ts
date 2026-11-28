import { describe, expect, it } from 'vitest';
import { gstCsv } from '../../src/modules/ops/reports.js';

describe('GST register CSV', () => {
  const report = (buyerName: string | null) => ({
    from: '2026-11-01',
    to: '2026-11-30',
    byRate: [],
    totals: { invoices: 1, cancelled: 0, taxable: '0.00', cgst: '0.00', sgst: '0.00', igst: '0.00', total: '0.00' },
    invoices: [{ id: 'x', invoiceNumber: 'INV2627-000001', date: '2026-11-16', status: 'ISSUED' as const, buyerName, buyerGstin: null, placeOfSupply: 'Tamil Nadu (33)', taxable: '254.24', cgst: '22.88', sgst: '22.88', igst: '0.00', total: '300.00' }],
  });

  it('quotes every cell and keeps numbers as numbers', () => {
    const csv = gstCsv(report('Asha "AK" Kumar'));
    const [head, row] = csv.trim().split('\r\n');
    expect(head).toMatch(/^"Invoice number","Date"/);
    expect(row).toBe('"INV2627-000001","2026-11-16","ISSUED","Asha ""AK"" Kumar","","Tamil Nadu (33)","254.24","22.88","22.88","0.00","300.00"');
  });

  it('neutralises spreadsheet formulas in customer-supplied text (CSV injection)', () => {
    for (const evil of ['=HYPERLINK("http://x")', '+1+1', '@SUM(A1)', '-2+3']) {
      const row = gstCsv(report(evil)).trim().split('\r\n')[1]!;
      expect(row).toContain(`"'${evil.replace(/"/g, '""')}"`);
    }
  });
});

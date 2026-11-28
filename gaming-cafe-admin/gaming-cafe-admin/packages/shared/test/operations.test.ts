import { describe, expect, it } from 'vitest';
import {
  allocateDiscount,
  amountInWords,
  billableOvertimeMinutes,
  cancelReturnsStock,
  ceilToSlot,
  changeDue,
  computeInvoice,
  expectedDrawerCash,
  extractGst,
  financialYearCode,
  floorToSlot,
  needsWarning,
  pausedMinutes,
  remainingSeconds,
  signedCash,
  stateCodeFor,
  transitionOrder,
} from '../src/index.js';

describe('GST extraction (prices are tax-inclusive)', () => {
  it('extracts 18% from ₹118 exactly', () => {
    expect(extractGst('118.00', '18.00')).toEqual({ taxable: '100.00', tax: '18.00', cgst: '9.00', sgst: '9.00', igst: '0.00' });
  });
  it('rounds taxable half-up and gives SGST the odd paisa', () => {
    const r = extractGst('100.00', '18.00');
    expect(r.taxable).toBe('84.75');
    expect(r.tax).toBe('15.25');
    expect([r.cgst, r.sgst]).toEqual(['7.62', '7.63']);
  });
  it('uses IGST for inter-state and handles 0% and 5%', () => {
    expect(extractGst('105.00', '5.00', true)).toEqual({ taxable: '100.00', tax: '5.00', cgst: '0.00', sgst: '0.00', igst: '5.00' });
    expect(extractGst('50.00', '0.00').tax).toBe('0.00');
  });
  it('taxable + tax always equals gross', () => {
    for (const g of ['0.01', '1.00', '99.99', '359.00', '1234.57']) {
      for (const r of ['5.00', '12.00', '18.00', '28.00']) {
        const x = extractGst(g, r);
        expect(Number(x.taxable) * 100 + Number(x.tax) * 100).toBeCloseTo(Number(g) * 100, 6);
      }
    }
  });
});

describe('discount allocation and invoice totals', () => {
  it('splits a discount proportionally and exactly', () => {
    expect(allocateDiscount(['300.00', '100.00'], '40.00')).toEqual(['30.00', '10.00']);
    const parts = allocateDiscount(['33.33', '33.33', '33.34'], '10.00');
    expect(parts.reduce((s, p) => s + Number(p) * 100, 0)).toBe(1000);
  });
  it('rejects a discount larger than the bill', () => {
    expect(() => allocateDiscount(['10.00'], '10.01')).toThrow();
  });
  it('builds a mixed-rate invoice whose totals reconcile', () => {
    const inv = computeInvoice(
      [
        { description: 'PS5 2 hr', sac: '999649', quantity: 1, amount: '360.00', ratePercent: '18.00' },
        { description: 'Cold coffee', sac: '996331', quantity: 2, amount: '240.00', ratePercent: '5.00' },
      ],
      '60.00',
      { registered: true, interState: false },
    );
    expect(inv.total).toBe('540.00');
    expect(inv.discount).toBe('60.00');
    expect(Number(inv.taxable) + Number(inv.cgst) + Number(inv.sgst)).toBeCloseTo(540, 6);
    expect(inv.byRate.map((r) => r.ratePercent)).toEqual(['5.00', '18.00']);
  });
  it('an unregistered cafe issues a bill of supply with no tax', () => {
    const inv = computeInvoice([{ description: 'PC 1 hr', sac: '999649', quantity: 1, amount: '100.00', ratePercent: '18.00' }], '0.00', { registered: false, interState: false });
    expect([inv.cgst, inv.sgst, inv.igst, inv.taxable]).toEqual(['0.00', '0.00', '0.00', '100.00']);
    expect(inv.lines[0]!.ratePercent).toBe('0.00');
  });
});

describe('invoice helpers', () => {
  it('writes amounts in Indian words', () => {
    expect(amountInWords('0.00')).toBe('Rupees Zero Only');
    expect(amountInWords('540.00')).toBe('Rupees Five Hundred Forty Only');
    expect(amountInWords('125000.50')).toBe('Rupees One Lakh Twenty Five Thousand and Fifty Paise Only');
    expect(amountInWords('31234567.00')).toBe('Rupees Three Crore Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Only');
  });
  it('maps states to GST codes and dates to financial years', () => {
    expect(stateCodeFor('Tamil Nadu')).toBe('33');
    expect(stateCodeFor(' tamil  nadu ')).toBe('33');
    expect(stateCodeFor('Jammu & Kashmir')).toBe('01');
    expect(stateCodeFor('Atlantis')).toBeNull();
    expect(financialYearCode('2026-03-31')).toBe('2526');
    expect(financialYearCode('2026-04-01')).toBe('2627');
  });
});

describe('kitchen order flow', () => {
  it('allows only the defined transitions', () => {
    expect(transitionOrder('PENDING', 'CONFIRM')).toBe('CONFIRMED');
    expect(transitionOrder('CONFIRMED', 'START')).toBe('PREPARING');
    expect(transitionOrder('PREPARING', 'READY')).toBe('READY');
    expect(transitionOrder('READY', 'SERVE')).toBe('SERVED');
    expect(transitionOrder('SERVED', 'CANCEL')).toBeNull();
    expect(transitionOrder('PENDING', 'SERVE')).toBeNull();
  });
  it('returns stock only when nothing was cooked', () => {
    expect(cancelReturnsStock('CONFIRMED')).toBe(true);
    expect(cancelReturnsStock('PREPARING')).toBe(false);
  });
});

describe('session clock', () => {
  const end = new Date('2026-11-20T12:00:00Z');
  it('counts down, freezes while paused and goes negative in overtime', () => {
    expect(remainingSeconds({ status: 'ACTIVE', scheduledEndAt: end, pausedAt: null }, new Date('2026-11-20T11:50:00Z'))).toBe(600);
    expect(remainingSeconds({ status: 'PAUSED', scheduledEndAt: end, pausedAt: new Date('2026-11-20T11:40:00Z') }, new Date('2026-11-20T11:55:00Z'))).toBe(1200);
    expect(remainingSeconds({ status: 'ACTIVE', scheduledEndAt: end, pausedAt: null }, new Date('2026-11-20T12:01:00Z'))).toBe(-60);
  });
  it('warns once in the last five minutes of an active session', () => {
    const s = { status: 'ACTIVE' as const, scheduledEndAt: end, pausedAt: null, warningSentAt: null };
    expect(needsWarning(s, new Date('2026-11-20T11:54:00Z'))).toBe(false);
    expect(needsWarning(s, new Date('2026-11-20T11:56:00Z'))).toBe(true);
    expect(needsWarning({ ...s, warningSentAt: new Date() }, new Date('2026-11-20T11:56:00Z'))).toBe(false);
    expect(needsWarning(s, new Date('2026-11-20T12:00:30Z'))).toBe(false);
  });
  it('bills overtime in 15-minute blocks after the grace period', () => {
    expect(billableOvertimeMinutes(end, new Date('2026-11-20T12:05:00Z'), 5)).toBe(0);
    expect(billableOvertimeMinutes(end, new Date('2026-11-20T12:05:01Z'), 5)).toBe(15);
    expect(billableOvertimeMinutes(end, new Date('2026-11-20T12:16:00Z'), 5)).toBe(30);
    expect(billableOvertimeMinutes(end, new Date('2026-11-20T11:59:00Z'), 0)).toBe(0);
  });
  it('rounds pauses up to minutes and snaps times to the slot grid', () => {
    expect(pausedMinutes(new Date('2026-11-20T11:00:00Z'), new Date('2026-11-20T11:07:10Z'))).toBe(8);
    expect(floorToSlot(new Date('2026-11-20T11:07:10Z')).toISOString()).toBe('2026-11-20T11:00:00.000Z');
    expect(ceilToSlot(new Date('2026-11-20T11:07:10Z')).toISOString()).toBe('2026-11-20T11:15:00.000Z');
    expect(ceilToSlot(new Date('2026-11-20T11:15:00Z')).toISOString()).toBe('2026-11-20T11:15:00.000Z');
  });
});

describe('cash drawer', () => {
  it('computes expected cash from signed movements', () => {
    const txns = [
      { type: 'OPENING' as const, amount: '2000.00' },
      { type: 'SALE' as const, amount: signedCash('SALE', '540.00') },
      { type: 'REFUND' as const, amount: signedCash('REFUND', '100.00') },
      { type: 'PAYOUT' as const, amount: signedCash('PAYOUT', '250.00') },
      { type: 'DEPOSIT' as const, amount: signedCash('DEPOSIT', '500.00') },
      { type: 'ADJUSTMENT' as const, amount: '-10.00' },
      { type: 'CLOSING' as const, amount: '2680.00' },
    ];
    expect(expectedDrawerCash(txns)).toBe('2680.00');
  });
  it('gives change and never a negative change', () => {
    expect(changeDue('500.00', '360.00')).toBe('140.00');
    expect(changeDue('300.00', '360.00')).toBe('0.00');
  });
});

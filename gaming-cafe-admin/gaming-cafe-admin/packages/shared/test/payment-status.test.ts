import { describe, expect, it } from 'vitest';
import { allocateTenders, bookingMoney, bookingPaymentStatus } from '../src/payment-status.js';
import { hhmmToMinute, lateMinutes, minuteToHhmm, workedMinutes } from '../src/attendance.js';
import { hasPermission, ROLE_PERMISSIONS } from '../src/permissions.js';

describe('bookingPaymentStatus', () => {
  const b = (total: string, amountPaid: string, amountRefunded = '0.00', pendingRefunds = 0) => bookingPaymentStatus({ total, amountPaid, amountRefunded, pendingRefunds });
  it('online booking with nothing collected is unpaid', () => expect(b('300.00', '0.00')).toBe('UNPAID'));
  it('advance only is partially paid', () => expect(b('300.00', '100.00')).toBe('PARTIALLY_PAID'));
  it('fully collected is paid', () => expect(b('300.00', '300.00')).toBe('PAID'));
  it('free booking counts as paid', () => expect(b('0.00', '0.00')).toBe('PAID'));
  it('a refund in flight wins', () => expect(b('300.00', '300.00', '0.00', 1)).toBe('REFUND_PENDING'));
  it('partial refund', () => expect(b('300.00', '300.00', '100.00')).toBe('PARTIALLY_REFUNDED'));
  it('full refund', () => expect(b('300.00', '300.00', '300.00')).toBe('REFUNDED'));
});

describe('bookingMoney', () => {
  it('outstanding never goes negative', () => {
    expect(bookingMoney({ total: '300.00', amountPaid: '100.00', amountRefunded: '0.00' })).toEqual({ total: '300.00', paid: '100.00', outstanding: '200.00' });
    expect(bookingMoney({ total: '300.00', amountPaid: '400.00', amountRefunded: '0.00' }).outstanding).toBe('0.00');
  });
});

describe('allocateTenders', () => {
  it('spreads tenders across bills in order', () => {
    const out = allocateTenders(['300.00', '200.00'], [{ method: 'CASH', amount: '350.00', tendered: '500.00' }, { method: 'UPI', amount: '150.00', reference: 'U1' }]);
    expect(out[0]).toEqual([{ method: 'CASH', amount: '300.00', tendered: '500.00' }]);
    expect(out[1]).toEqual([{ method: 'CASH', amount: '50.00' }, { method: 'UPI', amount: '150.00', reference: 'U1' }]);
  });
  it('partial payment leaves later bills empty', () => {
    expect(allocateTenders(['300.00', '200.00'], [{ method: 'UPI', amount: '100.00' }])).toEqual([[{ method: 'UPI', amount: '100.00' }], []]);
  });
  it('rejects overpayment', () => expect(() => allocateTenders(['100.00'], [{ method: 'CASH', amount: '100.01' }])).toThrow(RangeError));
});

describe('attendance rules', () => {
  it('late only beyond grace', () => {
    expect(lateMinutes(9 * 60 + 5, 540, 10)).toBe(0);
    expect(lateMinutes(9 * 60 + 25, 540, 10)).toBe(25);
    expect(lateMinutes(9 * 60 + 25, null, 10)).toBe(0);
  });
  it('worked minutes', () => {
    expect(workedMinutes('2026-12-05T03:30:00Z', '2026-12-05T11:45:00Z')).toBe(495);
    expect(workedMinutes('2026-12-05T03:30:00Z', null)).toBe(0);
  });
  it('HH:MM round trip', () => {
    expect(hhmmToMinute('09:30')).toBe(570);
    expect(minuteToHhmm(570)).toBe('09:30');
    expect(hhmmToMinute('')).toBeNull();
    expect(() => hhmmToMinute('25:00')).toThrow();
  });
});

describe('new roles', () => {
  it('receptionist collects payments but cannot refund or see finance', () => {
    expect(hasPermission('RECEPTIONIST', 'pos:operate')).toBe(true);
    expect(hasPermission('RECEPTIONIST', 'booking:refund')).toBe(false);
    expect(hasPermission('RECEPTIONIST', 'finance:view')).toBe(false);
  });
  it('gaming staff runs sessions only', () => {
    expect(hasPermission('GAMING_STAFF', 'session:operate')).toBe(true);
    expect(hasPermission('GAMING_STAFF', 'pos:operate')).toBe(false);
    expect(hasPermission('GAMING_STAFF', 'booking:manage')).toBe(false);
  });
  it('every role can check itself in', () => {
    for (const role of Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>) expect(hasPermission(role, 'attendance:self')).toBe(true);
  });
  it('only owner and manager manage attendance', () => {
    expect(hasPermission('MANAGER', 'attendance:manage')).toBe(true);
    expect(hasPermission('STAFF', 'attendance:manage')).toBe(false);
  });
});

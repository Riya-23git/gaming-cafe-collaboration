import { randomBytes } from 'node:crypto';
import PDFDocument from 'pdfkit';
import {
  addMoney,
  amountInWords,
  compareMoney,
  computeInvoice,
  financialYearCode,
  localIsoDate,
  stateCodeFor,
  subtractMoney,
  type InvoiceLine,
  type InvoiceLineInput,
} from '@gcs/shared';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { audit } from '../audit/audit.js';
import { nextNumber, type Actor } from '../booking/state.js';
import { notifyCustomer } from '../messaging/notify.js';
import { balanceDue } from '../payments/engine.js';
import { primaryOrigin } from '../public/seo-routes.js';
import { db } from './common.js';

/**
 * Bills and GST tax invoices.
 *
 * A bill is either a booking (gaming + extensions + overtime + every food order on it) or a counter food sale
 * (an order without a booking). Prices are GST-inclusive, so tax is extracted per line (`@gcs/shared/gst`), the
 * bill-level discount is spread across lines in proportion, and intra-state supplies split into CGST + SGST.
 * A cafe without a GSTIN issues a *bill of supply* (no tax shown).
 *
 * Numbers are gap-free per financial year ("INV2627-000001", ≤ 16 characters as GST rules require): the
 * sequence row is locked in the issuing transaction, which also serialises the "one active invoice per bill" check.
 */

export type BillTarget = { bookingId: string } | { orderId: string };
export type BillKind = 'BOOKING' | 'ORDER';

export interface Bill {
  kind: BillKind;
  id: string;
  number: string;
  branchId: string;
  userId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  status: string;
  lines: InvoiceLineInput[];
  gross: string;
  discount: string;
  total: string;
  paid: string;
  refunded: string;
  balance: string;
  /** Paid more than the bill now comes to (e.g. an order was cancelled): money to give back. */
  credit: string;
  payments: Array<{ id: string; method: string; provider: string; status: string; amount: string; amountRefunded: string; reference: string | null; capturedAt: Date | null; createdAt: Date; paymentLinkUrl: string | null }>;
  orders: Array<{ id: string; orderNumber: string; status: string; total: string; items: Array<{ name: string; quantity: number; lineTotal: string }> }>;
  meta: Record<string, unknown>;
}

const SETTLEABLE = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'];
const minutesLabel = (m: number) => (m % 60 === 0 ? `${m / 60} hr` : m > 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`);

function paymentView(p: { id: string; method: string; provider: string; status: string; amount: Prisma.Decimal; amountRefunded: Prisma.Decimal; capturedAt: Date | null; createdAt: Date; metadata: unknown }) {
  const md = (p.metadata ?? {}) as { reference?: string; shortUrl?: string };
  return { id: p.id, method: p.method, provider: p.provider, status: p.status, amount: p.amount.toFixed(2), amountRefunded: p.amountRefunded.toFixed(2), reference: md.reference ?? null, capturedAt: p.capturedAt, createdAt: p.createdAt, paymentLinkUrl: md.shortUrl ?? null };
}

/** Everything on a bill, computed from the database. Throws if the stored totals do not add up. */
export async function loadBill(target: BillTarget): Promise<Bill> {
  const ops = requireTenant().operations;
  if ('bookingId' in target) {
    const b = await db().booking.findFirst({
      where: { id: target.bookingId },
      include: {
        station: { select: { name: true } },
        orders: { where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' }, include: { orderItems: { orderBy: { createdAt: 'asc' } } } },
        payments: { where: { status: { not: 'FAILED' } }, orderBy: { createdAt: 'asc' } },
        gameSession: { select: { startedAt: true, endedAt: true } },
      },
    });
    if (!b) throw new AppError('NOT_FOUND', 'Booking not found');
    const snap = b.pricingSnapshot as { sessionSubtotal?: string; session?: { subtotal?: string }; durationMinutes?: number; playMinutes?: number; extensions?: Array<{ minutes: number; amount: string }>; overtime?: { minutes: number; amount: string } };
    const extensions = snap.extensions ?? [];
    const baseMinutes = snap.playMinutes ?? snap.durationMinutes ?? b.durationMinutes - extensions.reduce((s, e) => s + e.minutes, 0);
    const lines: InvoiceLineInput[] = [
      { description: `Gaming: ${b.station.name}, ${minutesLabel(baseMinutes)}${b.players > 1 ? `, ${b.players} players` : ''}`, sac: ops.gamingSacCode, quantity: 1, amount: snap.sessionSubtotal ?? snap.session?.subtotal ?? '0.00', ratePercent: ops.gamingGstRatePercent },
      ...extensions.map((e) => ({ description: `Extension: ${minutesLabel(e.minutes)}`, sac: ops.gamingSacCode, quantity: 1, amount: e.amount, ratePercent: ops.gamingGstRatePercent })),
      ...(snap.overtime && compareMoney(snap.overtime.amount, '0.00') > 0 ? [{ description: `Overtime: ${minutesLabel(snap.overtime.minutes)}`, sac: ops.gamingSacCode, quantity: 1, amount: snap.overtime.amount, ratePercent: ops.gamingGstRatePercent }] : []),
      ...b.orders.flatMap((o) => o.orderItems.map((it) => ({ description: it.nameSnapshot, sac: ops.foodSacCode, quantity: it.quantity, amount: it.lineTotal.toFixed(2), ratePercent: it.taxRatePercent.toFixed(2) }))),
    ];
    const gross = addMoney('0.00', ...lines.map((l) => l.amount));
    const discount = b.discountTotal.toFixed(2);
    if (compareMoney(subtractMoney(gross, discount), b.total.toFixed(2)) !== 0) {
      logger.error({ bookingId: b.id, gross, discount, total: b.total.toFixed(2) }, 'bill does not add up');
      throw new AppError('CONFLICT', 'This bill does not add up. Please contact support.');
    }
    const paid = b.amountPaid.toFixed(2);
    const refunded = b.amountRefunded.toFixed(2);
    const net = subtractMoney(paid, refunded);
    return {
      kind: 'BOOKING',
      id: b.id,
      number: b.bookingNumber,
      branchId: b.branchId,
      userId: b.userId,
      customerName: b.customerName,
      customerPhone: b.customerPhone,
      status: b.status,
      lines,
      gross,
      discount,
      total: b.total.toFixed(2),
      paid,
      refunded,
      balance: balanceDue(b),
      credit: compareMoney(net, b.total.toFixed(2)) > 0 ? subtractMoney(net, b.total.toFixed(2)) : '0.00',
      // Abandoned online checkouts (CREATED, no link) are not shown; open payment links are.
      payments: b.payments.filter((p) => p.status !== 'CREATED' || Boolean((p.metadata as { shortUrl?: string } | null)?.shortUrl)).map(paymentView),
      orders: b.orders.map((o) => ({ id: o.id, orderNumber: o.orderNumber, status: o.status, total: o.total.toFixed(2), items: o.orderItems.map((i) => ({ name: i.nameSnapshot, quantity: i.quantity, lineTotal: i.lineTotal.toFixed(2) })) })),
      meta: { station: b.station.name, startAt: b.startAt, endAt: b.endAt, sessionStartedAt: b.gameSession?.startedAt ?? null, sessionEndedAt: b.gameSession?.endedAt ?? null, discounts: { membership: b.membershipDiscount.toFixed(2), coupon: b.couponDiscount.toFixed(2), loyalty: b.loyaltyDiscount.toFixed(2), manual: subtractMoney(discount, addMoney(b.membershipDiscount.toFixed(2), b.couponDiscount.toFixed(2), b.loyaltyDiscount.toFixed(2))) } },
    };
  }
  const o = await db().order.findFirst({
    where: { id: target.orderId },
    include: { orderItems: { orderBy: { createdAt: 'asc' } }, payments: { where: { status: { notIn: ['FAILED'] } }, orderBy: { createdAt: 'asc' } }, user: { select: { name: true, phone: true } } },
  });
  if (!o) throw new AppError('NOT_FOUND', 'Order not found');
  if (o.bookingId) return loadBill({ bookingId: o.bookingId });
  const lines = o.orderItems.map((it) => ({ description: it.nameSnapshot, sac: ops.foodSacCode, quantity: it.quantity, amount: it.lineTotal.toFixed(2), ratePercent: it.taxRatePercent.toFixed(2) }));
  const payments = o.payments.filter((p) => p.status !== 'CREATED' || Boolean((p.metadata as { shortUrl?: string } | null)?.shortUrl));
  const refunded = addMoney('0.00', ...o.payments.map((p) => p.amountRefunded.toFixed(2)));
  const total = o.status === 'CANCELLED' ? '0.00' : o.total.toFixed(2);
  const net = subtractMoney(o.amountPaid.toFixed(2), refunded);
  const due = subtractMoney(total, net);
  return {
    kind: 'ORDER',
    id: o.id,
    number: o.orderNumber,
    branchId: o.branchId,
    userId: o.userId,
    customerName: o.user?.name ?? null,
    customerPhone: o.user?.phone ?? null,
    status: o.status,
    lines,
    gross: o.subtotal.toFixed(2),
    discount: o.discount.toFixed(2),
    total,
    paid: o.amountPaid.toFixed(2),
    refunded,
    balance: compareMoney(due, '0.00') > 0 ? due : '0.00',
    credit: compareMoney(net, total) > 0 ? subtractMoney(net, total) : '0.00',
    payments: payments.map(paymentView),
    orders: [{ id: o.id, orderNumber: o.orderNumber, status: o.status, total: o.total.toFixed(2), items: o.orderItems.map((i) => ({ name: i.nameSnapshot, quantity: i.quantity, lineTotal: i.lineTotal.toFixed(2) })) }],
    meta: {},
  };
}

export function billSettleable(bill: Bill): boolean {
  return bill.kind === 'ORDER' ? bill.status !== 'CANCELLED' : SETTLEABLE.includes(bill.status);
}

/* ------------------------------------------------------------------ issue ------------------------------------------- */

interface StoredInvoiceLines {
  document: 'TAX_INVOICE' | 'BILL_OF_SUPPLY';
  reference: string;
  items: InvoiceLine[];
  byRate: Array<{ ratePercent: string; taxable: string; cgst: string; sgst: string; igst: string }>;
  gross: string;
  discount: string;
  payments: Array<{ method: string; amount: string; reference: string | null }>;
  seller: { name: string; legalName: string | null; address: string; state: string; stateCode: string | null; phone: string | null; email: string | null };
  station?: string;
}

/** Issues the tax invoice for a fully paid bill. One active invoice per bill; idempotent when nothing changed. */
export async function issueInvoice(target: BillTarget, opts: { buyerName?: string; buyerGstin?: string }, actor: Actor) {
  const bill = await loadBill(target);
  if (!billSettleable(bill)) throw new AppError('CONFLICT', 'Only confirmed or completed bills can be invoiced');
  if (compareMoney(bill.total, '0.00') <= 0) throw new AppError('CONFLICT', 'Nothing to invoice on this bill');
  if (compareMoney(bill.balance, '0.00') > 0) throw new AppError('CONFLICT', `Collect the balance (₹${bill.balance}) before issuing the invoice`);
  const tenant = requireTenant();
  const branch = await db().branch.findFirstOrThrow({ where: { id: bill.branchId } });
  const sellerGstin = branch.gstin ?? tenant.operations.gstin;
  const sellerState = stateCodeFor(branch.state);
  const buyerState = opts.buyerGstin?.slice(0, 2) ?? null;
  const interState = Boolean(sellerGstin && buyerState && sellerState && buyerState !== sellerState);
  const totals = computeInvoice(bill.lines, bill.discount, { registered: Boolean(sellerGstin), interState });
  if (compareMoney(totals.total, bill.total) !== 0) throw new AppError('CONFLICT', 'This bill does not add up. Please contact support.');
  const issuedOn = localIsoDate(new Date(), tenant.timezone);
  const fy = financialYearCode(issuedOn);
  const stored: StoredInvoiceLines = {
    document: sellerGstin ? 'TAX_INVOICE' : 'BILL_OF_SUPPLY',
    reference: bill.number,
    items: totals.lines,
    byRate: totals.byRate,
    gross: totals.gross,
    discount: totals.discount,
    payments: bill.payments.filter((p) => ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status)).map((p) => ({ method: p.method, amount: subtractMoney(p.amount, p.amountRefunded), reference: p.reference })),
    seller: {
      name: tenant.name,
      legalName: tenant.operations.legalName,
      address: [branch.addressLine1, branch.addressLine2, branch.city, `${branch.state} ${branch.postalCode}`].filter(Boolean).join(', '),
      state: branch.state,
      stateCode: sellerState,
      phone: branch.phone ?? null,
      email: branch.email ?? null,
    },
    ...(bill.meta.station ? { station: String(bill.meta.station) } : {}),
  };

  const billWhere = bill.kind === 'BOOKING' ? { bookingId: bill.id } : { orderId: bill.id };
  const current = await db().taxInvoice.findFirst({ where: { status: 'ISSUED', ...billWhere } });
  if (current) {
    if (compareMoney(current.total.toFixed(2), totals.total) === 0 && (current.buyerGstin ?? null) === (opts.buyerGstin ?? null)) {
      return { id: current.id, invoiceNumber: current.invoiceNumber, total: current.total.toFixed(2), created: false };
    }
    throw new AppError('CONFLICT', `Invoice ${current.invoiceNumber} already exists for this bill. Cancel it first to issue a corrected one.`);
  }

  const result = await db().$transaction(async (tx) => {
    const invoiceNumber = await nextNumber(tx, `invoice-${fy}`, `INV${fy}`); // locks the sequence row → serialises issuers
    // Re-check under the lock: a concurrent request may have just issued one (the number is rolled back with us).
    const raced = await tx.taxInvoice.findFirst({ where: { status: 'ISSUED', ...billWhere }, select: { invoiceNumber: true } });
    if (raced) throw new AppError('CONFLICT', `Invoice ${raced.invoiceNumber} was just issued for this bill`);
    const invoice = await tx.taxInvoice.create({
      data: {
        tenantId: requireTenantId(),
        invoiceNumber,
        branchId: bill.branchId,
        bookingId: bill.kind === 'BOOKING' ? bill.id : null,
        orderId: bill.kind === 'ORDER' ? bill.id : null,
        userId: bill.userId,
        sellerGstin,
        buyerGstin: opts.buyerGstin ?? null,
        buyerName: (opts.buyerName ?? bill.customerName ?? null)?.slice(0, 200) ?? null,
        buyerPhone: bill.customerPhone,
        placeOfSupply: sellerState ? `${branch.state} (${sellerState})` : branch.state,
        subtotal: totals.taxable,
        cgst: totals.cgst,
        sgst: totals.sgst,
        igst: totals.igst,
        total: totals.total,
        lines: stored as unknown as Prisma.InputJsonValue,
        accessToken: randomBytes(24).toString('base64url'),
        issuedById: actor.type === 'STAFF' ? actor.id : null,
      },
    });
    return invoice;
  });
  await audit({ action: 'invoice.issued', entityType: 'tax_invoice', entityId: result.id, after: { number: result.invoiceNumber, total: totals.total, bill: bill.number } });
  return { id: result.id, invoiceNumber: result.invoiceNumber, total: result.total.toFixed(2), created: true };
}

/**
 * After a payment or the end of a session: issue the invoice when the bill is settled and finished (booking
 * completed, or a counter sale). If the bill changed after invoicing, the old invoice is cancelled and a new one
 * issued, so the invoice always matches what was paid.
 */
export async function maybeAutoInvoice(target: BillTarget, actor: Actor): Promise<string | null> {
  const bill = await loadBill(target);
  const finished = bill.kind === 'ORDER' ? bill.status !== 'CANCELLED' : bill.status === 'COMPLETED';
  if (!finished || compareMoney(bill.balance, '0.00') > 0 || compareMoney(bill.total, '0.00') <= 0) return null;
  const existing = await db().taxInvoice.findFirst({ where: { status: 'ISSUED', ...(bill.kind === 'BOOKING' ? { bookingId: bill.id } : { orderId: bill.id }) } });
  if (existing && compareMoney(existing.total.toFixed(2), bill.total) === 0) return existing.id;
  if (existing) await cancelInvoice(existing.id, 'Bill changed after invoicing; replaced automatically');
  const r = await issueInvoice(target, existing ? { ...(existing.buyerName ? { buyerName: existing.buyerName } : {}), ...(existing.buyerGstin ? { buyerGstin: existing.buyerGstin } : {}) } : {}, actor);
  if (r.created && bill.userId) await sendInvoice(r.id).catch((err: unknown) => logger.warn({ invoiceId: r.id, err: (err as Error).message }, 'could not send invoice'));
  return r.id;
}

export async function cancelInvoice(invoiceId: string, reason: string) {
  const inv = await db().taxInvoice.findFirst({ where: { id: invoiceId } });
  if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found');
  const moved = await db().taxInvoice.updateMany({ where: { id: invoiceId, status: 'ISSUED' }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason.slice(0, 255) } });
  if (!moved.count) throw new AppError('CONFLICT', 'This invoice is already cancelled');
  await audit({ action: 'invoice.cancelled', entityType: 'tax_invoice', entityId: invoiceId, after: { number: inv.invoiceNumber, reason } });
}

export async function invoiceLink(invoiceId: string): Promise<string> {
  const inv = await db().taxInvoice.findFirstOrThrow({ where: { id: invoiceId }, select: { accessToken: true } });
  return `${await primaryOrigin()}/api/v1/public/invoices/${inv.accessToken}.pdf`;
}

/** WhatsApp the invoice link to the customer on the bill. */
export async function sendInvoice(invoiceId: string): Promise<{ sent: boolean }> {
  const inv = await db().taxInvoice.findFirst({ where: { id: invoiceId } });
  if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found');
  if (inv.status !== 'ISSUED') throw new AppError('CONFLICT', 'This invoice is cancelled');
  if (!inv.userId) throw new AppError('CONFLICT', 'This bill has no customer phone. Add the customer to send it on WhatsApp.');
  const id = await notifyCustomer({ userId: inv.userId, templateKey: 'invoice_issued', params: [inv.invoiceNumber, `₹${inv.total.toFixed(2).replace(/\.00$/, '')}`, await invoiceLink(inv.id)], title: `Invoice ${inv.invoiceNumber}`, data: { invoiceId: inv.id } });
  return { sent: Boolean(id) };
}

/* -------------------------------------------------------------------- PDF ------------------------------------------- */

const rs = (v: string) => `Rs. ${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: string) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Renders an invoice as PDF: `a4` (full GST layout) or `receipt` (80 mm thermal printer). Built-in PDF fonts
 * are used, so amounts are printed as "Rs." (the ₹ glyph is not in the standard fonts).
 */
export async function renderInvoicePdf(invoiceId: string, format: 'a4' | 'receipt' = 'a4'): Promise<Buffer> {
  const inv = await db().taxInvoice.findFirst({ where: { id: invoiceId } });
  if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found');
  const data = inv.lines as unknown as StoredInvoiceLines;
  const tz = requireTenant().timezone;
  const issued = new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(inv.issuedAt);
  const title = data.document === 'TAX_INVOICE' ? 'TAX INVOICE' : 'BILL OF SUPPLY';
  const cancelled = inv.status === 'CANCELLED';
  const hasIgst = compareMoney(inv.igst.toFixed(2), '0.00') > 0;

  return new Promise<Buffer>((resolve, reject) => {
    const receipt = format === 'receipt';
    const width = receipt ? 226 : 595.28;
    const height = receipt ? 260 + data.items.length * 26 + data.byRate.length * 12 + data.payments.length * 12 : 841.89;
    const doc = new PDFDocument({ size: [width, height], margin: receipt ? 12 : 40, info: { Title: `${title} ${inv.invoiceNumber}`, Author: data.seller.name } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const left = doc.page.margins.left;
    const right = width - doc.page.margins.right;
    const w = right - left;

    if (receipt) {
      doc.font('Helvetica-Bold').fontSize(10).text(data.seller.legalName ?? data.seller.name, { align: 'center' });
      doc.font('Helvetica').fontSize(7).text(data.seller.address, { align: 'center' });
      if (inv.sellerGstin) doc.text(`GSTIN: ${inv.sellerGstin}`, { align: 'center' });
      doc.moveDown(0.4).font('Helvetica-Bold').fontSize(8).text(cancelled ? `${title} (CANCELLED)` : title, { align: 'center' });
      doc.font('Helvetica').fontSize(7).text(`No. ${inv.invoiceNumber}   ${issued}`, { align: 'center' });
      doc.text(`Ref ${data.reference}${data.station ? ` · ${data.station}` : ''}`, { align: 'center' });
      if (inv.buyerName) doc.text(`Customer: ${inv.buyerName}${inv.buyerGstin ? ` (${inv.buyerGstin})` : ''}`, { align: 'center' });
      doc.moveDown(0.4).moveTo(left, doc.y).lineTo(right, doc.y).dash(1, { space: 1 }).stroke().undash().moveDown(0.3);
      for (const l of data.items) {
        const y = doc.y;
        doc.font('Helvetica').fontSize(7).text(`${l.quantity} x ${l.description}`, left, y, { width: w - 55 });
        doc.text(num(l.amount), right - 55, y, { width: 55, align: 'right' });
        if (data.document === 'TAX_INVOICE') doc.fontSize(6).fillColor('#555').text(`SAC ${l.sac} · GST ${Number(l.ratePercent)}%`, left).fillColor('#000');
      }
      doc.moveDown(0.3).moveTo(left, doc.y).lineTo(right, doc.y).dash(1, { space: 1 }).stroke().undash().moveDown(0.3);
      const row = (label: string, value: string, bold = false) => {
        const y = doc.y;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 9 : 7).text(label, left, y, { width: w - 70 });
        doc.text(value, right - 70, y, { width: 70, align: 'right' });
      };
      row('Gross', num(data.gross));
      if (compareMoney(data.discount, '0.00') > 0) row('Discount', `-${num(data.discount)}`);
      if (data.document === 'TAX_INVOICE') {
        row('Taxable value', num(inv.subtotal.toFixed(2)));
        if (hasIgst) row('IGST', num(inv.igst.toFixed(2)));
        else {
          row('CGST', num(inv.cgst.toFixed(2)));
          row('SGST', num(inv.sgst.toFixed(2)));
        }
      }
      row('TOTAL', rs(inv.total.toFixed(2)), true);
      doc.moveDown(0.3);
      for (const p of data.payments) row(`Paid: ${p.method}${p.reference ? ` (${p.reference})` : ''}`, num(p.amount));
      doc.moveDown(0.5).font('Helvetica').fontSize(6).text(amountInWords(inv.total.toFixed(2)), { align: 'center' });
      doc.text('Prices include GST. Thank you, game on!', { align: 'center' });
      doc.end();
      return;
    }

    // ── A4 ──
    doc.font('Helvetica-Bold').fontSize(16).text(data.seller.legalName ?? data.seller.name, left, 40);
    if (data.seller.legalName && data.seller.legalName !== data.seller.name) doc.font('Helvetica').fontSize(9).text(`Trading as ${data.seller.name}`);
    doc.font('Helvetica').fontSize(9).text(data.seller.address, { width: w * 0.6 });
    if (data.seller.phone || data.seller.email) doc.text([data.seller.phone, data.seller.email].filter(Boolean).join(' · '));
    if (inv.sellerGstin) doc.font('Helvetica-Bold').text(`GSTIN: ${inv.sellerGstin}`);
    doc.font('Helvetica-Bold').fontSize(14).text(title, left, 40, { width: w, align: 'right' });
    if (cancelled) doc.fillColor('#B91C1C').fontSize(11).text('CANCELLED', { width: w, align: 'right' }).fillColor('#000');
    doc.font('Helvetica').fontSize(9);
    doc.text(`Invoice no: ${inv.invoiceNumber}`, { width: w, align: 'right' });
    doc.text(`Date: ${issued}`, { width: w, align: 'right' });
    doc.text(`Place of supply: ${inv.placeOfSupply}`, { width: w, align: 'right' });
    doc.text(`Reference: ${data.reference}`, { width: w, align: 'right' });

    doc.y = Math.max(doc.y, 150);
    doc.moveDown(0.5).font('Helvetica-Bold').fontSize(10).text('Bill to', left);
    doc.font('Helvetica').fontSize(9).text(inv.buyerName ?? 'Walk-in customer');
    if (inv.buyerPhone) doc.text(inv.buyerPhone);
    if (inv.buyerGstin) doc.text(`GSTIN: ${inv.buyerGstin}`);
    if (data.station) doc.text(`Station: ${data.station}`);

    // Table
    const cols = data.document === 'TAX_INVOICE'
      ? [
          { k: '#', w: 22, a: 'left' as const },
          { k: 'Description', w: 165, a: 'left' as const },
          { k: 'SAC', w: 45, a: 'left' as const },
          { k: 'Qty', w: 28, a: 'right' as const },
          { k: 'GST %', w: 35, a: 'right' as const },
          { k: 'Taxable', w: 60, a: 'right' as const },
          { k: hasIgst ? 'IGST' : 'CGST+SGST', w: 60, a: 'right' as const },
          { k: 'Total', w: w - 415, a: 'right' as const },
        ]
      : [
          { k: '#', w: 22, a: 'left' as const },
          { k: 'Description', w: 300, a: 'left' as const },
          { k: 'Qty', w: 40, a: 'right' as const },
          { k: 'Amount', w: w - 362, a: 'right' as const },
        ];
    let y = doc.y + 14;
    const drawRow = (values: string[], bold: boolean) => {
      let x = left;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      const h = Math.max(...values.map((v, i) => doc.heightOfString(v, { width: cols[i]!.w - 4 })));
      values.forEach((v, i) => {
        doc.text(v, x + 2, y, { width: cols[i]!.w - 4, align: cols[i]!.a });
        x += cols[i]!.w;
      });
      y += h + 6;
      doc.moveTo(left, y - 3).lineTo(right, y - 3).strokeColor('#DDDDDD').stroke().strokeColor('#000');
    };
    doc.rect(left, y - 4, w, 18).fill('#F1F1F4').fillColor('#000');
    drawRow(cols.map((c) => c.k), true);
    data.items.forEach((l, i) => {
      if (data.document === 'TAX_INVOICE') {
        const tax = hasIgst ? l.igst : addMoney(l.cgst, l.sgst);
        drawRow([String(i + 1), l.description + (compareMoney(l.discount, '0.00') > 0 ? ` (less discount ${num(l.discount)})` : ''), l.sac, String(l.quantity), `${Number(l.ratePercent)}%`, num(l.taxable), num(tax), num(l.total)], false);
      } else {
        drawRow([String(i + 1), l.description + (compareMoney(l.discount, '0.00') > 0 ? ` (less discount ${num(l.discount)})` : ''), String(l.quantity), num(l.total)], false);
      }
    });

    // Totals
    y += 6;
    const totalRow = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9);
      doc.text(label, right - 260, y, { width: 160, align: 'right' });
      doc.text(value, right - 100, y, { width: 100, align: 'right' });
      y += bold ? 18 : 14;
    };
    totalRow('Gross amount', rs(data.gross));
    if (compareMoney(data.discount, '0.00') > 0) totalRow('Discount', `- ${rs(data.discount)}`);
    if (data.document === 'TAX_INVOICE') {
      totalRow('Taxable value', rs(inv.subtotal.toFixed(2)));
      if (hasIgst) totalRow('IGST', rs(inv.igst.toFixed(2)));
      else {
        totalRow('CGST', rs(inv.cgst.toFixed(2)));
        totalRow('SGST', rs(inv.sgst.toFixed(2)));
      }
    }
    totalRow('Total', rs(inv.total.toFixed(2)), true);
    doc.font('Helvetica-Oblique').fontSize(9).text(amountInWords(inv.total.toFixed(2)), left, y + 4, { width: w });
    y = doc.y + 12;

    if (data.document === 'TAX_INVOICE') {
      doc.font('Helvetica-Bold').fontSize(9).text('Tax summary', left, y);
      y = doc.y + 4;
      for (const r of data.byRate) {
        doc.font('Helvetica').fontSize(8.5).text(`GST ${Number(r.ratePercent)}%: taxable ${num(r.taxable)}${hasIgst ? `, IGST ${num(r.igst)}` : `, CGST ${num(r.cgst)}, SGST ${num(r.sgst)}`}`, left, y);
        y = doc.y + 2;
      }
      y += 8;
    }
    if (data.payments.length) {
      doc.font('Helvetica-Bold').fontSize(9).text('Payments received', left, y);
      y = doc.y + 4;
      for (const p of data.payments) {
        doc.font('Helvetica').fontSize(8.5).text(`${p.method}${p.reference ? ` (ref ${p.reference})` : ''}: ${rs(p.amount)}`, left, y);
        y = doc.y + 2;
      }
    }
    if (cancelled && inv.cancelReason) doc.fillColor('#B91C1C').font('Helvetica').fontSize(9).text(`Cancelled: ${inv.cancelReason}`, left, y + 10).fillColor('#000');
    doc.font('Helvetica').fontSize(8).fillColor('#555').text('Prices include GST. This is a computer-generated invoice and needs no signature.', left, height - 60, { width: w, align: 'center' });
    doc.end();
  });
}

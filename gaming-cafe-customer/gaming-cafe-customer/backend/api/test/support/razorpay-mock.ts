import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/**
 * In-process Razorpay API double for tests (the sandbox cannot reach api.razorpay.com). It implements the
 * endpoints the platform uses with Razorpay's response shapes, checks Basic auth, keeps state per order,
 * honours refund idempotency keys, and lets tests inject failures.
 */
export interface MockPayment {
  id: string;
  entity: 'payment';
  order_id: string;
  amount: number;
  currency: 'INR';
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  method: string;
  amount_refunded: number;
  error_code: string | null;
  error_description: string | null;
  created_at: number;
}

export class RazorpayMock {
  readonly orders = new Map<string, { id: string; amount: number; currency: string; receipt: string; status: string; notes: Record<string, string> }>();
  readonly payments = new Map<string, MockPayment>();
  readonly refunds = new Map<string, { id: string; payment_id: string; amount: number; status: 'pending' | 'processed' | 'failed'; key: string }>();
  readonly links = new Map<string, { id: string; short_url: string; status: 'created' | 'paid' | 'cancelled'; amount: number; reference_id: string; payments: Array<{ payment_id: string; amount: number; status: string; method: string }> }>();
  readonly subscriptions = new Map<string, { id: string; entity: 'subscription'; plan_id: string; status: string; short_url: string; current_start: number | null; current_end: number | null; notes: Record<string, string>; total_count: number; cancel_at_cycle_end?: boolean; pending_plan_id?: string | null }>();
  readonly calls: Array<{ method: string; path: string }> = [];
  /** Extra key pairs accepted (e.g. the platform's own account for SaaS billing). */
  readonly alsoAccept: Array<[string, string]> = [];
  /** Next N refund calls fail with this behaviour. */
  refundFailure: { kind: 'retryable' | 'fatal'; times: number } | null = null;
  refundStatus: 'pending' | 'processed' = 'processed';
  failOrders = false;
  private server: Server | undefined;

  constructor(
    readonly keyId = 'rzp_test_mockkey',
    readonly keySecret = 'mock_key_secret_0123456789',
    readonly webhookSecret = 'mock_webhook_secret_0123',
  ) {}

  start(port = 4599): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    return new Promise((resolve) => this.server!.listen(port, '127.0.0.1', () => resolve()));
  }
  stop(): Promise<void> {
    return new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** Simulates the customer completing Checkout: returns what the browser handler would receive. */
  pay(orderId: string, status: MockPayment['status'] = 'captured', method = 'upi') {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`unknown order ${orderId}`);
    const id = `pay_${randomBytes(7).toString('hex')}`;
    const p: MockPayment = { id, entity: 'payment', order_id: orderId, amount: order.amount, currency: 'INR', status, method, amount_refunded: 0, error_code: status === 'failed' ? 'BAD_REQUEST_ERROR' : null, error_description: status === 'failed' ? 'Payment declined by bank' : null, created_at: Math.floor(Date.now() / 1000) };
    this.payments.set(id, p);
    if (status === 'captured') order.status = 'paid';
    return { razorpay_order_id: orderId, razorpay_payment_id: id, razorpay_signature: this.checkoutSignature(orderId, id), payment: p };
  }
  /** Simulates the customer paying a payment link; returns the payment (as the webhook would carry it). */
  payLink(linkId: string, method = 'upi') {
    const link = this.links.get(linkId);
    if (!link) throw new Error(`unknown payment link ${linkId}`);
    const orderId = `order_${randomBytes(7).toString('hex')}`;
    const id = `pay_${randomBytes(7).toString('hex')}`;
    const p: MockPayment = { id, entity: 'payment', order_id: orderId, amount: link.amount, currency: 'INR', status: 'captured', method, amount_refunded: 0, error_code: null, error_description: null, created_at: Math.floor(Date.now() / 1000) };
    this.payments.set(id, p);
    link.status = 'paid';
    link.payments.push({ payment_id: id, amount: link.amount, status: 'captured', method });
    return { link, payment: p };
  }
  /** Simulates Razorpay charging a subscription for a period; returns the webhook entities. */
  chargeSubscription(subId: string, amountPaise: number, status: 'captured' | 'failed' = 'captured') {
    const sub = this.subscriptions.get(subId);
    if (!sub) throw new Error(`unknown subscription ${subId}`);
    const now = Math.floor(Date.now() / 1000);
    if (status === 'captured') {
      sub.status = 'active';
      sub.current_start = sub.current_end ?? now;
      sub.current_end = sub.current_start + 30 * 86_400;
      if (sub.pending_plan_id) {
        sub.plan_id = sub.pending_plan_id;
        sub.pending_plan_id = null;
      }
    } else sub.status = 'pending';
    const payment = { id: `pay_${randomBytes(7).toString('hex')}`, entity: 'payment', amount: amountPaise, currency: 'INR', status, invoice_id: `inv_${randomBytes(6).toString('hex')}`, method: 'card', error_description: status === 'failed' ? 'Card declined' : null };
    return { subscription: { ...sub }, payment };
  }
  checkoutSignature(orderId: string, paymentId: string) {
    return createHmac('sha256', this.keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  }
  /** A signed webhook body + headers, exactly as Razorpay sends them. */
  webhook(event: string, entity: { payment?: object; refund?: object; payment_link?: object; subscription?: object }, eventId = `evt_${randomBytes(8).toString('hex')}`, secret = this.webhookSecret) {
    const body = JSON.stringify({ entity: 'event', event, payload: { ...(entity.payment ? { payment: { entity: entity.payment } } : {}), ...(entity.refund ? { refund: { entity: entity.refund } } : {}), ...(entity.payment_link ? { payment_link: { entity: entity.payment_link } } : {}), ...(entity.subscription ? { subscription: { entity: entity.subscription } } : {}) }, created_at: Math.floor(Date.now() / 1000) });
    return { body, headers: { 'content-type': 'application/json', 'x-razorpay-event-id': eventId, 'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex') } };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname.replace(/^\/v1/, '');
    this.calls.push({ method: req.method ?? 'GET', path });
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const err = (status: number, description: string) => send(status, { error: { code: 'BAD_REQUEST_ERROR', description } });
    const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
    if (![[this.keyId, this.keySecret], ...this.alsoAccept].some(([id, secret]) => req.headers.authorization === basic(id!, secret!))) return err(401, 'Authentication failed');

    let m: RegExpMatchArray | null;
    if (req.method === 'POST' && path === '/orders') {
      if (this.failOrders) return err(500, 'Internal error');
      const id = `order_${randomBytes(7).toString('hex')}`;
      const o = { id, amount: Number(body.amount), currency: String(body.currency), receipt: String(body.receipt), status: 'created', notes: (body.notes ?? {}) as Record<string, string> };
      this.orders.set(id, o);
      return send(200, { ...o, entity: 'order' });
    }
    if (req.method === 'POST' && path === '/subscriptions') {
      const id = `sub_${randomBytes(7).toString('hex')}`;
      const sub = { id, entity: 'subscription' as const, plan_id: String(body.plan_id), status: 'created', short_url: `https://rzp.io/i/${id.slice(4, 12)}`, current_start: null, current_end: null, notes: (body.notes ?? {}) as Record<string, string>, total_count: Number(body.total_count ?? 12) };
      this.subscriptions.set(id, sub);
      return send(200, sub);
    }
    if ((m = path.match(/^\/subscriptions\/([^/]+)$/))) {
      const sub = this.subscriptions.get(m[1]!);
      if (!sub) return err(400, 'The id provided does not exist');
      if (req.method === 'GET') return send(200, sub);
      if (req.method === 'PATCH') {
        if (body.schedule_change_at === 'now') sub.plan_id = String(body.plan_id);
        else sub.pending_plan_id = String(body.plan_id);
        return send(200, sub);
      }
    }
    if (req.method === 'POST' && (m = path.match(/^\/subscriptions\/([^/]+)\/cancel$/))) {
      const sub = this.subscriptions.get(m[1]!);
      if (!sub) return err(400, 'The id provided does not exist');
      if (Number(body.cancel_at_cycle_end) === 1) sub.cancel_at_cycle_end = true;
      else sub.status = 'cancelled';
      return send(200, sub);
    }
    if (req.method === 'POST' && path === '/payment_links') {
      if (this.failOrders) return err(500, 'Internal error');
      const id = `plink_${randomBytes(7).toString('hex')}`;
      const link = { id, short_url: `https://rzp.io/i/${id.slice(6, 14)}`, status: 'created' as const, amount: Number(body.amount), reference_id: String(body.reference_id), payments: [] };
      this.links.set(id, link);
      return send(200, link);
    }
    if (req.method === 'GET' && (m = path.match(/^\/payment_links\/([^/]+)$/))) {
      const link = this.links.get(m[1]!);
      return link ? send(200, { ...link, payments: link.payments.length ? link.payments : null }) : err(400, 'The id provided does not exist');
    }
    if (req.method === 'POST' && (m = path.match(/^\/payment_links\/([^/]+)\/cancel$/))) {
      const link = this.links.get(m[1]!);
      if (!link) return err(400, 'The id provided does not exist');
      if (link.status === 'paid') return err(400, 'Payment link cannot be cancelled as it is already paid');
      (link as { status: string }).status = 'cancelled';
      return send(200, link);
    }
    if (req.method === 'GET' && (m = path.match(/^\/orders\/([^/]+)\/payments$/))) {
      return send(200, { entity: 'collection', items: [...this.payments.values()].filter((p) => p.order_id === m![1]) });
    }
    if (req.method === 'GET' && (m = path.match(/^\/payments\/([^/]+)$/))) {
      const p = this.payments.get(m[1]!);
      return p ? send(200, p) : err(400, 'The id provided does not exist');
    }
    if (req.method === 'GET' && path === '/payments') {
      const all = [...this.payments.values()];
      return send(200, { entity: 'collection', count: all.length, items: all.slice(Number(url.searchParams.get('skip') ?? 0), Number(url.searchParams.get('skip') ?? 0) + 100) });
    }
    if (req.method === 'POST' && (m = path.match(/^\/payments\/([^/]+)\/capture$/))) {
      const p = this.payments.get(m[1]!);
      if (!p) return err(400, 'The id provided does not exist');
      p.status = 'captured';
      return send(200, p);
    }
    if (req.method === 'POST' && (m = path.match(/^\/payments\/([^/]+)\/refund$/))) {
      const p = this.payments.get(m[1]!);
      if (!p) return err(400, 'The id provided does not exist');
      const key = String(req.headers['x-idempotency-key'] ?? '');
      const prior = [...this.refunds.values()].find((r) => r.key && r.key === key);
      if (prior) return send(200, { ...prior, entity: 'refund' });
      if (this.refundFailure && this.refundFailure.times > 0) {
        this.refundFailure.times -= 1;
        const kind = this.refundFailure.kind;
        if (this.refundFailure.times === 0) this.refundFailure = null;
        return kind === 'retryable' ? err(503, 'Service unavailable') : err(400, 'The refund amount exceeds the amount captured');
      }
      const amount = Number(body.amount);
      if (p.amount_refunded + amount > p.amount) return err(400, 'The refund amount exceeds the amount captured');
      p.amount_refunded += amount;
      if (p.amount_refunded === p.amount) p.status = 'refunded';
      const r = { id: `rfnd_${randomBytes(7).toString('hex')}`, payment_id: p.id, amount, status: this.refundStatus, key };
      this.refunds.set(r.id, r);
      return send(200, { ...r, entity: 'refund' });
    }
    return err(404, `No route ${req.method} ${path}`);
  }
}

import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

interface FakePayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  amount_refunded?: number;
  error_code?: string;
  error_description?: string;
}

// A fake Razorpay. Nothing here touches the network.
const gw = vi.hoisted(() => ({
  seq: 0,
  createCalls: 0,
  failFetch: false,
  orders: new Map<string, { id: string; amount: number; currency: string; receipt: string }>(),
  payments: new Map<string, FakePayment>(),
}));

vi.mock('../src/modules/payments/razorpay.client.js', () => ({
  getGateway: () => ({
    async createOrder(p: { amount: number; currency: string; receipt: string }) {
      gw.createCalls += 1;
      const order = { id: `order_${++gw.seq}`, amount: p.amount, currency: p.currency, receipt: p.receipt };
      gw.orders.set(order.id, order);
      return order;
    },
    async fetchPayment(id: string) {
      if (gw.failFetch) throw new Error('gateway down');
      const p = gw.payments.get(id);
      if (!p) throw new Error('no such payment');
      return p;
    },
    async fetchOrderPayments(orderId: string) {
      return [...gw.payments.values()].filter((p) => p.order_id === orderId);
    },
  }),
}));

let app: Express;
let CatalogueModule: typeof import('../src/modules/module-catalogue/module.model.js').CatalogueModule;
let Entitlement: typeof import('../src/modules/entitlements/entitlement.model.js').Entitlement;
let Order: typeof import('../src/modules/orders/order.model.js').Order;
let Payment: typeof import('../src/modules/payments/payment.model.js').Payment;
let counter = 0;

const API = '/api/v1';
const PASSWORD = 'Sup3rSecret1';
const KEY_SECRET = 'key_secret_for_tests';
const WEBHOOK_SECRET = 'webhook_secret_for_tests';
const PRICE = 49900;
const TAX = Math.round((PRICE * 1800) / 10_000); // 8982
const TOTAL = PRICE + TAX;

const client = () => request.agent(app).set('X-Requested-With', 'lifeos');
const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex');
const checkoutSig = (orderId: string, paymentId: string) => hmac(KEY_SECRET, `${orderId}|${paymentId}`);

interface TestUser {
  agent: ReturnType<typeof client>;
  userId: string;
}
async function signup(): Promise<TestUser> {
  const agent = client();
  const res = await agent.post(`${API}/auth/signup`).send({ name: 'Buyer', email: `pay${++counter}@example.com`, password: PASSWORD });
  return { agent, userId: res.body.data.user.id as string };
}

const moduleId = async (slug: string) => (await CatalogueModule.findOne({ slug }))!._id;
const hasAccess = async (u: TestUser, slug: string) => (await u.agent.get(`${API}/modules/${slug}/access`)).status === 200;

async function newOrder(u: TestUser, slug = 'expenses') {
  const res = await u.agent.post(`${API}/orders`).send({ moduleSlug: slug });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.order as { id: string; totalAmount: number; [k: string]: unknown };
}

/** Order that has a gateway order and is ready to be paid. */
async function checkout(u: TestUser, slug = 'expenses') {
  const order = await newOrder(u, slug);
  const res = await u.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { order, gatewayOrderId: res.body.data.razorpayOrderId as string };
}

function gatewayPayment(over: Partial<FakePayment> & { order_id: string }): FakePayment {
  const p: FakePayment = { id: `pay_${++gw.seq}`, amount: TOTAL, currency: 'INR', status: 'captured', ...over };
  gw.payments.set(p.id, p);
  return p;
}

const verify = (u: TestUser, gatewayOrderId: string, paymentId: string, signature?: string) =>
  u.agent.post(`${API}/payments/razorpay/verify`).send({
    razorpay_order_id: gatewayOrderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature ?? checkoutSig(gatewayOrderId, paymentId),
  });

let eventSeq = 0;
function webhook(body: object, opts: { eventId?: string; signature?: string } = {}) {
  const raw = JSON.stringify(body);
  return request(app)
    .post(`${API}/payments/razorpay/webhook`)
    .set('Content-Type', 'application/json')
    .set('x-razorpay-event-id', opts.eventId ?? `evt_${++eventSeq}`)
    .set('x-razorpay-signature', opts.signature ?? hmac(WEBHOOK_SECRET, raw))
    .send(raw);
}
const paymentEvent = (event: string, p: FakePayment) => ({ event, payload: { payment: { entity: p } } });

beforeAll(async () => {
  await startTestDb();
  const { createApp } = await import('../src/app.js');
  ({ CatalogueModule } = await import('../src/modules/module-catalogue/module.model.js'));
  ({ Entitlement } = await import('../src/modules/entitlements/entitlement.model.js'));
  ({ Order } = await import('../src/modules/orders/order.model.js'));
  ({ Payment } = await import('../src/modules/payments/payment.model.js'));
  const { ensureSystemRoles } = await import('../src/modules/roles/role.service.js');
  const { ensureDefaultModules } = await import('../src/modules/module-catalogue/module.service.js');
  await syncIndexes();
  await ensureSystemRoles();
  await ensureDefaultModules();
  // Fixture prices for tests only; the real catalogue has none.
  await CatalogueModule.updateOne({ slug: 'expenses' }, { priceMinor: PRICE, isPurchasable: true });
  await CatalogueModule.updateOne({ slug: 'fitness' }, { priceMinor: 12345, isPurchasable: true });
  app = createApp();
});

afterAll(stopTestDb);
beforeEach(() => {
  gw.failFetch = false;
});

describe('creating an order (server-side pricing)', () => {
  it('requires authentication', async () => {
    expect((await client().post(`${API}/orders`).send({ moduleSlug: 'expenses' })).status).toBe(401);
    expect((await client().get(`${API}/orders`)).status).toBe(401);
  });

  it('computes price, tax and total on the server in integer minor units', async () => {
    const u = await signup();
    const order = await newOrder(u);
    expect(order).toMatchObject({
      subtotal: PRICE,
      taxAmount: TAX,
      discountAmount: 0,
      totalAmount: TOTAL,
      currency: 'INR',
      status: 'created',
      billingType: 'one_time',
    });
    expect(order.items).toEqual([{ moduleSlug: 'expenses', moduleName: 'Expense Tracker', quantity: 1, unitPrice: PRICE }]);
    for (const n of [order.subtotal, order.taxAmount, order.totalAmount] as number[]) expect(Number.isInteger(n)).toBe(true);
  });

  it('rounds tax to a whole minor unit', async () => {
    const u = await signup();
    const order = await newOrder(u, 'fitness'); // 12345 * 18% = 2222.1
    expect(order.taxAmount).toBe(2222);
    expect(order.totalAmount).toBe(12345 + 2222);
  });

  it('ignores any price, amount or total the client sends', async () => {
    const u = await signup();
    const res = await u.agent
      .post(`${API}/orders`)
      .send({ moduleSlug: 'expenses', price: 1, priceMinor: 1, amount: 1, totalAmount: 1, unitPrice: 1 });
    expect(res.status).toBe(201);
    expect(res.body.data.order.totalAmount).toBe(TOTAL);
  });

  it('reuses an open order for the same module', async () => {
    const u = await signup();
    expect((await newOrder(u)).id).toBe((await newOrder(u)).id);
  });

  it('cancels a stale open order when the price has changed and creates a new one', async () => {
    const u = await signup();
    const first = await newOrder(u, 'fitness');
    await CatalogueModule.updateOne({ slug: 'fitness' }, { priceMinor: 20000 });
    const second = await newOrder(u, 'fitness');
    await CatalogueModule.updateOne({ slug: 'fitness' }, { priceMinor: 12345 });
    expect(second.id).not.toBe(first.id);
    expect(second.subtotal).toBe(20000);
    expect((await Order.findById(first.id))!.status).toBe('cancelled');
  });

  it('rejects modules that cannot be bought', async () => {
    const u = await signup();
    const post = (moduleSlug: string) => u.agent.post(`${API}/orders`).send({ moduleSlug });
    expect((await post('goals')).body.code).toBe('NOT_PURCHASABLE'); // no price configured
    expect((await post('tasks')).body.code).toBe('NOT_PURCHASABLE'); // included by default
    expect((await post('nope')).status).toBe(404);
    expect((await u.agent.post(`${API}/orders`).send({})).status).toBe(400);

    await CatalogueModule.updateOne({ slug: 'habits' }, { priceMinor: 1000, isPurchasable: true, billingType: 'subscription', billingInterval: 'month' });
    expect((await post('habits')).body.code).toBe('BILLING_TYPE_UNSUPPORTED');
    await CatalogueModule.updateOne({ slug: 'habits' }, { priceMinor: null, isPurchasable: false, billingType: 'one_time', billingInterval: null });
  });

  it('refuses to sell a module the user already owns', async () => {
    const u = await signup();
    await Entitlement.updateOne(
      { userId: u.userId, moduleId: await moduleId('expenses') },
      { $set: { source: 'admin_grant', status: 'active', startsAt: new Date(Date.now() - 1000), expiresAt: null } },
      { upsert: true },
    );
    const res = await u.agent.post(`${API}/orders`).send({ moduleSlug: 'expenses' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_OWNED');
  });

  it('snapshots name and price so catalogue edits do not change history', async () => {
    const u = await signup();
    const order = await newOrder(u, 'fitness');
    await CatalogueModule.updateOne({ slug: 'fitness' }, { name: 'Renamed', priceMinor: 99999 });
    const got = await u.agent.get(`${API}/orders/${order.id}`);
    await CatalogueModule.updateOne({ slug: 'fitness' }, { name: 'Fitness Tracker', priceMinor: 12345 });
    expect(got.body.data.order.items[0]).toMatchObject({ moduleName: 'Fitness Tracker', unitPrice: 12345 });
  });

  it('shows the refund policy only if configured, and never invents one', async () => {
    const u = await signup();
    const order = await newOrder(u);
    expect(order.refundPolicy).toBe('Test refund policy');
  });
});

describe('order visibility', () => {
  it('lists only the caller\'s orders and hides others as 404', async () => {
    const a = await signup();
    const b = await signup();
    const order = await newOrder(a);
    expect((await b.agent.get(`${API}/orders/${order.id}`)).status).toBe(404);
    expect((await b.agent.get(`${API}/orders`)).body.data.orders).toEqual([]);
    expect((await a.agent.get(`${API}/orders`)).body.data.orders).toHaveLength(1);
    expect((await a.agent.get(`${API}/orders/not-an-id`)).status).toBe(404);
  });
});

describe('creating the gateway order', () => {
  it('creates the Razorpay order with the server-side total and returns only public details', async () => {
    const u = await signup();
    const order = await newOrder(u);
    const res = await u.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ keyId: 'rzp_test_dummy', amount: TOTAL, currency: 'INR' });
    expect(JSON.stringify(res.body)).not.toContain(KEY_SECRET);
    expect(JSON.stringify(res.body)).not.toContain(WEBHOOK_SECRET);
    const stored = await Order.findById(order.id);
    expect(stored!.status).toBe('pending_payment');
    expect(stored!.razorpayOrderId).toBe(res.body.data.razorpayOrderId);
  });

  it('is idempotent: repeat calls return the same gateway order without creating another', async () => {
    const u = await signup();
    const order = await newOrder(u);
    const before = gw.createCalls;
    const a = await u.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id });
    const b = await u.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id });
    expect(a.body.data.razorpayOrderId).toBe(b.body.data.razorpayOrderId);
    expect(gw.createCalls - before).toBe(1);
  });

  it('only works for the order owner and for payable orders', async () => {
    const a = await signup();
    const b = await signup();
    const order = await newOrder(a);
    expect((await b.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id })).status).toBe(404);
    await Order.updateOne({ _id: order.id }, { status: 'paid' });
    expect((await a.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id })).status).toBe(409);
  });
});

describe('verifying the checkout callback', () => {
  it('activates access only after a valid signature and a matching captured payment', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    expect(await hasAccess(u, 'expenses')).toBe(false);

    const p = gatewayPayment({ order_id: gatewayOrderId });
    const res = await verify(u, gatewayOrderId, p.id);
    expect(res.status).toBe(200);
    expect(res.body.data.order.status).toBe('paid');
    expect(res.body.data.payment).toMatchObject({ status: 'captured', signatureVerified: true, amount: TOTAL });

    expect(await hasAccess(u, 'expenses')).toBe(true);
    const ent = await Entitlement.findOne({ userId: u.userId, moduleId: await moduleId('expenses') });
    expect(ent).toMatchObject({ source: 'purchase', status: 'active' });
    expect(ent!.orderId!.toString()).toBe(order.id);
    expect(ent!.expiresAt ?? null).toBeNull();
  });

  it('rejects a bad signature and grants nothing', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    const res = await verify(u, gatewayOrderId, p.id, 'deadbeef');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_SIGNATURE');
    expect(await hasAccess(u, 'expenses')).toBe(false);
    expect(await Payment.countDocuments({ gatewayPaymentId: p.id })).toBe(0);
  });

  it('rejects a signature computed for a different payment id', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const real = gatewayPayment({ order_id: gatewayOrderId });
    const res = await verify(u, gatewayOrderId, real.id, checkoutSig(gatewayOrderId, 'pay_other'));
    expect(res.status).toBe(400);
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('a frontend "success" with missing or empty fields grants nothing', async () => {
    const u = await signup();
    await checkout(u);
    expect((await u.agent.post(`${API}/payments/razorpay/verify`).send({})).status).toBe(400);
    expect((await u.agent.post(`${API}/payments/razorpay/verify`).send({ razorpay_order_id: 'x', razorpay_payment_id: 'y', razorpay_signature: 'z' })).status).toBe(404);
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('is idempotent when the callback is sent twice', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    expect((await verify(u, gatewayOrderId, p.id)).status).toBe(200);
    expect((await verify(u, gatewayOrderId, p.id)).status).toBe(200);
    expect(await Payment.countDocuments({ gatewayPaymentId: p.id })).toBe(1);
    expect(await Entitlement.countDocuments({ userId: u.userId, moduleId: await moduleId('expenses') })).toBe(1);
  });

  it('refuses a payment whose amount differs from the order total', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId, amount: 100 });
    const res = await verify(u, gatewayOrderId, p.id);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAYMENT_AMOUNT_MISMATCH');
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('refuses a payment that belongs to a different gateway order', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const other = await checkout(await signup());
    const p = gatewayPayment({ order_id: other.gatewayOrderId });
    const res = await verify(u, gatewayOrderId, p.id);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAYMENT_ORDER_MISMATCH');
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('keeps the order pending when the gateway only authorized the payment', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId, status: 'authorized' });
    const res = await verify(u, gatewayOrderId, p.id);
    expect(res.status).toBe(200);
    expect(res.body.data.order.status).toBe('pending_payment');
    expect(await hasAccess(u, 'expenses')).toBe(false);
    expect((await Order.findById(order.id))!.status).toBe('pending_payment');
  });

  it('records a failed payment without granting access, and the order stays payable', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const failed = gatewayPayment({ order_id: gatewayOrderId, status: 'failed', error_code: 'BAD_REQUEST_ERROR', error_description: 'Card declined' });
    const res = await verify(u, gatewayOrderId, failed.id);
    expect(res.body.data.order.status).toBe('failed');
    expect(res.body.data.payment).toMatchObject({ status: 'failed', failureCode: 'BAD_REQUEST_ERROR', failureDescription: 'Card declined' });
    expect(await hasAccess(u, 'expenses')).toBe(false);

    // Retry on the same gateway order succeeds.
    const again = await u.agent.post(`${API}/payments/razorpay/create-order`).send({ orderId: order.id });
    expect(again.body.data.razorpayOrderId).toBe(gatewayOrderId);
    const ok = gatewayPayment({ order_id: gatewayOrderId });
    expect((await verify(u, gatewayOrderId, ok.id)).body.data.order.status).toBe('paid');
    expect(await hasAccess(u, 'expenses')).toBe(true);
  });

  it('cannot be used to verify another user\'s order', async () => {
    const a = await signup();
    const b = await signup();
    const { gatewayOrderId } = await checkout(a);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    expect((await verify(b, gatewayOrderId, p.id)).status).toBe(404);
    expect(await hasAccess(b, 'expenses')).toBe(false);
  });

  it('grants nothing if the gateway cannot be reached; the order stays pending', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    gw.failFetch = true;
    expect((await verify(u, gatewayOrderId, p.id)).status).toBeGreaterThanOrEqual(500);
    expect(await hasAccess(u, 'expenses')).toBe(false);
    expect((await Order.findById(order.id))!.status).toBe('pending_payment');
  });
});

describe('webhook', () => {
  it('rejects an invalid or missing signature', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    const body = paymentEvent('payment.captured', p);
    expect((await webhook(body, { signature: 'bad' })).status).toBe(400);
    expect((await webhook(body, { signature: '' })).status).toBe(400);
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('verifies the signature over the exact raw bytes', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    const raw = JSON.stringify(paymentEvent('payment.captured', p));
    const signature = hmac(WEBHOOK_SECRET, raw);
    // Same JSON, different bytes (pretty-printed): the signature must no longer match.
    const res = await request(app)
      .post(`${API}/payments/razorpay/webhook`)
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signature)
      .send(JSON.stringify(JSON.parse(raw), null, 2));
    expect(res.status).toBe(400);
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('activates access on a signed payment.captured event, without cookies or the CSRF header', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    const res = await webhook(paymentEvent('payment.captured', p));
    expect(res.status).toBe(200);
    expect((await Order.findById(order.id))!.status).toBe('paid');
    expect(await hasAccess(u, 'expenses')).toBe(true);
    expect((await Payment.findOne({ gatewayPaymentId: p.id }))!.confirmedBy).toBe('webhook');
  });

  it('ignores a duplicate delivery of the same event id', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    const body = paymentEvent('payment.captured', p);
    const first = await webhook(body, { eventId: 'evt_dup' });
    const second = await webhook(body, { eventId: 'evt_dup' });
    expect(first.body.data.duplicate).toBe(false);
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);
    expect(await Payment.countDocuments({ gatewayPaymentId: p.id })).toBe(1);
  });

  it('is idempotent across different events for the same payment (captured + order.paid)', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    await webhook(paymentEvent('payment.captured', p));
    await webhook(paymentEvent('order.paid', p));
    await verify(u, gatewayOrderId, p.id);
    expect(await Payment.countDocuments({ orderId: order.id })).toBe(1);
    expect(await Entitlement.countDocuments({ userId: u.userId, moduleId: await moduleId('expenses') })).toBe(1);
    expect((await Order.findById(order.id))!.status).toBe('paid');
  });

  it('records payment.failed without granting access', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId, status: 'failed' });
    expect((await webhook(paymentEvent('payment.failed', p))).status).toBe(200);
    expect((await Payment.findOne({ gatewayPaymentId: p.id }))!.status).toBe('failed');
    expect((await Order.findById(order.id))!.status).toBe('failed');
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('never lets a late "failed" event undo a captured payment', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    await webhook(paymentEvent('payment.captured', p));
    await webhook(paymentEvent('payment.failed', { ...p, status: 'failed' }));
    expect((await Payment.findOne({ gatewayPaymentId: p.id }))!.status).toBe('captured');
    expect((await Order.findById(order.id))!.status).toBe('paid');
    expect(await hasAccess(u, 'expenses')).toBe(true);
  });

  it('does not grant access for an event whose amount does not match', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId, amount: 1 });
    expect((await webhook(paymentEvent('payment.captured', p))).status).toBe(400);
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('acknowledges events for unknown orders and unrelated event types', async () => {
    const p = gatewayPayment({ order_id: 'order_unknown' });
    expect((await webhook(paymentEvent('payment.captured', p))).status).toBe(200);
    expect((await webhook({ event: 'settlement.processed', payload: {} })).status).toBe(200);
  });

  it('retries cleanly after a processing error (event is not marked as processed)', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId, amount: 1 }); // forces an error
    expect((await webhook(paymentEvent('payment.captured', p), { eventId: 'evt_retry' })).status).toBe(400);
    gw.payments.set(p.id, { ...p, amount: TOTAL });
    const fixed = await webhook(paymentEvent('payment.captured', { ...p, amount: TOTAL }), { eventId: 'evt_retry' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.data.duplicate).toBe(false);
    expect(await hasAccess(u, 'expenses')).toBe(true);
  });

  it('revokes purchased access on a full refund and records the refund', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    await webhook(paymentEvent('payment.captured', p));
    expect(await hasAccess(u, 'expenses')).toBe(true);

    gw.payments.set(p.id, { ...p, status: 'refunded', amount_refunded: TOTAL });
    const res = await webhook({ event: 'refund.processed', payload: { refund: { entity: { payment_id: p.id } } } });
    expect(res.status).toBe(200);
    expect(await hasAccess(u, 'expenses')).toBe(false);
    expect((await Order.findById(order.id))!.status).toBe('refunded');
    expect(await Payment.findOne({ gatewayPaymentId: p.id })).toMatchObject({ status: 'refunded', refundedAmount: TOTAL });
  });

  it('keeps access after a partial refund', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    await webhook(paymentEvent('payment.captured', p));
    gw.payments.set(p.id, { ...p, status: 'captured', amount_refunded: 1000 });
    await webhook({ event: 'refund.processed', payload: { refund: { entity: { payment_id: p.id } } } });
    expect(await hasAccess(u, 'expenses')).toBe(true);
    expect((await Order.findById(order.id))!.status).toBe('paid');
    expect((await Payment.findOne({ gatewayPaymentId: p.id }))!.refundedAmount).toBe(1000);
  });
});

describe('reconciliation and status', () => {
  it('settles an order whose callback and webhook were both missed', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    gatewayPayment({ order_id: gatewayOrderId }); // captured at the gateway, we never heard
    expect(await hasAccess(u, 'expenses')).toBe(false);

    const res = await u.agent.post(`${API}/payments/razorpay/reconcile`).send({ orderId: order.id });
    expect(res.status).toBe(200);
    expect(res.body.data.order.status).toBe('paid');
    expect(await hasAccess(u, 'expenses')).toBe(true);
  });

  it('leaves an order pending when the gateway has no captured payment', async () => {
    const u = await signup();
    const { order } = await checkout(u);
    const res = await u.agent.post(`${API}/payments/razorpay/reconcile`).send({ orderId: order.id });
    expect(res.body.data.order.status).toBe('pending_payment');
    expect(await hasAccess(u, 'expenses')).toBe(false);
  });

  it('reconcile is limited to the owner', async () => {
    const a = await signup();
    const b = await signup();
    const { order, gatewayOrderId } = await checkout(a);
    gatewayPayment({ order_id: gatewayOrderId });
    expect((await b.agent.post(`${API}/payments/razorpay/reconcile`).send({ orderId: order.id })).status).toBe(404);
  });

  it('the batch job settles stale pending orders', async () => {
    const u = await signup();
    const { order, gatewayOrderId } = await checkout(u);
    gatewayPayment({ order_id: gatewayOrderId });
    await Order.updateOne({ _id: order.id }, { updatedAt: new Date(Date.now() - 3_600_000) }, { timestamps: false });
    const { reconcilePendingOrders } = await import('../src/modules/payments/payment.service.js');
    expect(await reconcilePendingOrders(5)).toBeGreaterThanOrEqual(1);
    expect(await hasAccess(u, 'expenses')).toBe(true);
  });

  it('serves payment status to its owner only', async () => {
    const a = await signup();
    const b = await signup();
    const { gatewayOrderId } = await checkout(a);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    await verify(a, gatewayOrderId, p.id);
    const id = (await Payment.findOne({ gatewayPaymentId: p.id }))!.id as string;

    const ok = await a.agent.get(`${API}/payments/${id}/status`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.payment.status).toBe('captured');
    expect(ok.body.data.order.status).toBe('paid');
    expect((await b.agent.get(`${API}/payments/${id}/status`)).status).toBe(404);
    expect((await client().get(`${API}/payments/${id}/status`)).status).toBe(401);
  });

  it('billing history shows the payment reference and final status', async () => {
    const u = await signup();
    const { gatewayOrderId } = await checkout(u);
    const p = gatewayPayment({ order_id: gatewayOrderId });
    await verify(u, gatewayOrderId, p.id);
    const orders = (await u.agent.get(`${API}/orders`)).body.data.orders;
    expect(orders[0]).toMatchObject({ status: 'paid', payment: { gatewayPaymentId: p.id, status: 'captured' } });
  });
});

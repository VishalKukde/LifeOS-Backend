import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import { Order, type OrderDoc } from '../orders/order.model.js';
import { getOrderForUser, toPublicOrder, toPublicPayment } from '../orders/order.service.js';
import { activatePurchasedEntitlement, revokePurchasedEntitlement } from '../entitlements/entitlement.service.js';
import type { UserDoc } from '../users/user.model.js';
import { PAYMENT_RANK, PAYMENT_STATUSES, Payment, type PaymentDoc, type PaymentStatus } from './payment.model.js';
import { getGateway, type GatewayPayment } from './razorpay.client.js';
import { verifyCheckoutSignature } from './signature.js';

type ConfirmedBy = 'checkout_signature' | 'webhook' | 'reconciliation';

const GATEWAY_STATUS: Record<string, PaymentStatus> = {
  created: 'created',
  authorized: 'authorized',
  captured: 'captured',
  failed: 'failed',
  refunded: 'refunded',
};

/** Statuses a payment may be overwritten from when moving to `next` (never to a lower rank). */
const overwritableFrom = (next: PaymentStatus) =>
  PAYMENT_STATUSES.filter((s) => PAYMENT_RANK[s] <= PAYMENT_RANK[next]);

/**
 * Stores what the gateway says about one payment, after checking it really belongs to this order
 * and matches the amount and currency we charged. Idempotent, and status never moves backwards.
 */
export async function recordGatewayPayment(
  order: OrderDoc,
  gp: GatewayPayment & { amount_refunded?: number | undefined },
  confirmedBy: ConfirmedBy,
  signatureVerified = false,
): Promise<PaymentDoc> {
  if (!order.razorpayOrderId || gp.order_id !== order.razorpayOrderId) {
    throw badRequest('Payment does not belong to this order', 'PAYMENT_ORDER_MISMATCH');
  }
  if (gp.amount !== order.totalAmount || gp.currency.toUpperCase() !== order.currency) {
    logger.error({ orderId: order.id, paymentId: gp.id }, 'Gateway payment amount/currency does not match order');
    throw badRequest('Payment amount does not match the order', 'PAYMENT_AMOUNT_MISMATCH');
  }

  const status = GATEWAY_STATUS[gp.status] ?? 'created';
  const fields = {
    status,
    method: gp.method,
    failureCode: gp.error_code ?? undefined,
    failureDescription: gp.error_description ?? undefined,
    ...(status === 'captured' || status === 'refunded' ? { capturedAt: new Date() } : {}),
    ...(gp.amount_refunded !== undefined ? { refundedAmount: gp.amount_refunded } : {}),
    ...(status === 'refunded' ? { refundedAt: new Date() } : {}),
    confirmedBy,
  };

  const updated = await Payment.findOneAndUpdate(
    { gatewayPaymentId: gp.id, status: { $in: overwritableFrom(status) } },
    { $set: fields, ...(signatureVerified ? { $max: { signatureVerified: true } } : {}) },
    { returnDocument: 'after' },
  );
  if (updated) return updated;

  const existing = await Payment.findOne({ gatewayPaymentId: gp.id });
  if (existing) {
    // A later-ranked status is already stored; keep it, but remember the verified signature.
    if (signatureVerified && !existing.signatureVerified) {
      existing.signatureVerified = true;
      await existing.save();
    }
    return existing;
  }

  try {
    return await Payment.create({
      userId: order.userId,
      orderId: order._id,
      gatewayOrderId: order.razorpayOrderId,
      gatewayPaymentId: gp.id,
      amount: gp.amount,
      currency: order.currency,
      signatureVerified,
      ...fields,
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      // Lost a race with a concurrent delivery of the same payment; use what was stored.
      return (await Payment.findOne({ gatewayPaymentId: gp.id }))!;
    }
    throw err;
  }
}

/** Moves the order (and access) to match the payment. Safe to run repeatedly. */
export async function applyOrderOutcome(order: OrderDoc, payment: PaymentDoc): Promise<void> {
  const first = order.items[0];
  switch (payment.status) {
    case 'captured': {
      // Money is the source of truth: any not-yet-paid order becomes paid, even a cancelled one.
      await Order.updateOne(
        { _id: order._id, status: { $nin: ['paid', 'refunded'] } },
        { $set: { status: 'paid', paidAt: new Date() } },
      );
      // Always (re)assert access so a crash between the two writes heals on the next event.
      if (first) await activatePurchasedEntitlement(order.userId, first.moduleId, order._id);
      break;
    }
    case 'authorized':
      await Order.updateOne({ _id: order._id, status: { $in: ['created', 'failed'] } }, { $set: { status: 'pending_payment' } });
      break;
    case 'failed':
      await Order.updateOne({ _id: order._id, status: { $in: ['created', 'pending_payment'] } }, { $set: { status: 'failed' } });
      break;
    case 'refunded':
      await Order.updateOne({ _id: order._id, status: 'paid' }, { $set: { status: 'refunded' } });
      await revokePurchasedEntitlement(order._id);
      break;
    default:
      break;
  }
}

async function ownedOrderByGatewayId(userId: Types.ObjectId, gatewayOrderId: string): Promise<OrderDoc> {
  const order = await Order.findOne({ razorpayOrderId: gatewayOrderId, userId });
  if (!order) throw notFound('Order not found');
  return order;
}

/** Creates (once) the Razorpay order for one of the user's orders, using the stored server-side total. */
export async function createGatewayOrder(user: UserDoc, orderId: Types.ObjectId) {
  const order = await getOrderForUser(user._id, orderId);
  if (!['created', 'pending_payment', 'failed'].includes(order.status)) {
    throw conflict('This order can no longer be paid', 'ORDER_NOT_PAYABLE');
  }
  if (!env.RAZORPAY_KEY_ID) throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured');

  let gatewayOrderId = order.razorpayOrderId;
  if (!gatewayOrderId) {
    const created = await getGateway().createOrder({
      amount: order.totalAmount,
      currency: order.currency,
      receipt: order.receipt,
      notes: { orderId: order.id, userId: user.id },
    });
    if (created.amount !== order.totalAmount || created.currency.toUpperCase() !== order.currency) {
      throw new AppError(502, 'GATEWAY_ERROR', 'The payment provider returned unexpected order details.');
    }
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, razorpayOrderId: { $exists: false } },
      { $set: { razorpayOrderId: created.id, status: 'pending_payment' } },
      { returnDocument: 'after' },
    );
    // If another request attached a gateway order first, use that one (ours is an unused orphan).
    gatewayOrderId = claimed?.razorpayOrderId ?? (await Order.findById(order._id))?.razorpayOrderId;
  }
  if (!gatewayOrderId) throw new AppError(500, 'INTERNAL_ERROR', 'Could not prepare the payment');

  return {
    keyId: env.RAZORPAY_KEY_ID,
    razorpayOrderId: gatewayOrderId,
    amount: order.totalAmount,
    currency: order.currency,
    name: env.BUSINESS_NAME,
    description: order.items[0]?.moduleName ?? 'LifeOS purchase',
    prefill: { name: user.name, email: user.email },
  };
}

export interface CheckoutResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

/**
 * Handles the browser's post-checkout callback. The callback alone proves nothing: we verify
 * the signature, then ask the gateway for the payment and check order, amount and status.
 */
export async function verifyCheckoutPayment(user: UserDoc, input: CheckoutResult) {
  const order = await ownedOrderByGatewayId(user._id, input.razorpay_order_id);

  if (!verifyCheckoutSignature(input.razorpay_order_id, input.razorpay_payment_id, input.razorpay_signature)) {
    logger.warn({ orderId: order.id }, 'Checkout signature verification failed');
    throw badRequest('Payment verification failed', 'INVALID_SIGNATURE');
  }

  // Throws a 502 if the gateway is unreachable; the order stays pending until the webhook or a
  // reconcile settles it.
  const gp = await getGateway().fetchPayment(input.razorpay_payment_id);
  const payment = await recordGatewayPayment(order, gp, 'checkout_signature', true);
  await applyOrderOutcome(order, payment);

  const fresh = (await Order.findById(order._id))!;
  return { order: toPublicOrder(fresh, payment), payment: toPublicPayment(payment) };
}

/** Asks the gateway what happened to an order and applies it. Used when the outcome is uncertain. */
export async function reconcileOrder(order: OrderDoc): Promise<OrderDoc> {
  if (order.razorpayOrderId && ['created', 'pending_payment', 'failed', 'cancelled'].includes(order.status)) {
    const payments = await getGateway().fetchOrderPayments(order.razorpayOrderId);
    for (const gp of payments) {
      const payment = await recordGatewayPayment(order, gp, 'reconciliation');
      await applyOrderOutcome(order, payment);
    }
  }
  return (await Order.findById(order._id))!;
}

export async function reconcileForUser(userId: Types.ObjectId, orderId: Types.ObjectId) {
  const order = await reconcileOrder(await getOrderForUser(userId, orderId));
  const payment = await Payment.findOne({ orderId: order._id }).sort({ createdAt: -1 });
  return toPublicOrder(order, payment);
}

export async function getPaymentStatus(userId: Types.ObjectId, paymentId: Types.ObjectId) {
  const payment = await Payment.findOne({ _id: paymentId, userId });
  if (!payment) throw notFound('Payment not found');
  const order = await Order.findById(payment.orderId);
  return { payment: toPublicPayment(payment), order: order ? toPublicOrder(order, payment) : null };
}

/** For a scheduled job or script: settles stale unpaid orders that have a gateway order. */
export async function reconcilePendingOrders(olderThanMinutes = 5, limit = 200): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
  const orders = await Order.find({
    status: { $in: ['pending_payment', 'failed'] },
    razorpayOrderId: { $exists: true },
    updatedAt: { $lt: cutoff },
  }).limit(limit);
  let settled = 0;
  for (const order of orders) {
    try {
      const after = await reconcileOrder(order);
      if (after.status !== order.status) settled += 1;
    } catch (err) {
      logger.warn({ orderId: order.id, err: (err as Error).message }, 'Reconcile failed for order');
    }
  }
  return settled;
}

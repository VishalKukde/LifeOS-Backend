import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { findModuleBySlug } from '../module-catalogue/module.service.js';
import { getAccess } from '../entitlements/entitlement.service.js';
import { Payment, type PaymentDoc } from '../payments/payment.model.js';
import { Order, type OrderDoc } from './order.model.js';

const ORDER_REUSE_WINDOW_MS = 24 * 60 * 60 * 1000;
const UNPAID = ['created', 'pending_payment', 'failed'] as const;

/** Integer-only money maths (minor units). Rounds tax half-up to the nearest minor unit. */
export function calculateTotals(unitPrice: number, taxRateBasisPoints: number, discountAmount = 0) {
  const subtotal = unitPrice;
  const taxAmount = Math.round((subtotal * taxRateBasisPoints) / 10_000);
  const totalAmount = subtotal + taxAmount - discountAmount;
  return { subtotal, taxAmount, discountAmount, totalAmount };
}

export interface PublicPayment {
  id: string;
  orderId: string;
  gatewayPaymentId: string;
  status: string;
  amount: number;
  currency: string;
  signatureVerified: boolean;
  method: string | null;
  failureCode: string | null;
  failureDescription: string | null;
  capturedAt: Date | null;
  refundedAmount: number;
  createdAt: Date;
}

export function toPublicPayment(p: PaymentDoc): PublicPayment {
  return {
    id: p.id,
    orderId: p.orderId.toString(),
    gatewayPaymentId: p.gatewayPaymentId,
    status: p.status,
    amount: p.amount,
    currency: p.currency,
    signatureVerified: p.signatureVerified,
    method: p.method ?? null,
    failureCode: p.failureCode ?? null,
    failureDescription: p.failureDescription ?? null,
    capturedAt: p.capturedAt ?? null,
    refundedAmount: p.refundedAmount,
    createdAt: p.createdAt,
  };
}

export function toPublicOrder(order: OrderDoc, payment?: PaymentDoc | null) {
  return {
    id: order.id,
    receipt: order.receipt,
    items: order.items.map((i) => ({
      moduleSlug: i.moduleSlug,
      moduleName: i.moduleName,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
    })),
    subtotal: order.subtotal,
    taxAmount: order.taxAmount,
    discountAmount: order.discountAmount,
    totalAmount: order.totalAmount,
    taxRateBasisPoints: order.taxRateBasisPoints,
    currency: order.currency,
    billingType: order.billingType,
    status: order.status,
    paidAt: order.paidAt ?? null,
    createdAt: order.createdAt,
    payment: payment ? toPublicPayment(payment) : null,
    // Shown on the checkout review. Null means no policy has been configured/published.
    refundPolicy: env.REFUND_POLICY_TEXT ?? null,
    businessName: env.BUSINESS_NAME,
  };
}

const latestPayment = (orderId: Types.ObjectId) => Payment.findOne({ orderId }).sort({ createdAt: -1 });

export async function createOrder(userId: Types.ObjectId, moduleSlug: string): Promise<OrderDoc> {
  const module = await findModuleBySlug(moduleSlug);
  if (!module || !module.isPublished) throw notFound('Module not found');
  if (module.includedByDefault) {
    throw badRequest('This module is included with your account', 'NOT_PURCHASABLE');
  }
  // Price comes only from the catalogue. Nothing the client sends can change it.
  if (!module.isPurchasable || module.priceMinor === null || module.priceMinor === undefined) {
    throw badRequest('This module is not available to purchase', 'NOT_PURCHASABLE');
  }
  if (module.billingType !== 'one_time') {
    throw badRequest('Subscriptions are not supported yet', 'BILLING_TYPE_UNSUPPORTED');
  }
  if ((await getAccess(userId, module._id)).state === 'active') {
    throw conflict('You already have access to this module', 'ALREADY_OWNED');
  }

  const totals = calculateTotals(module.priceMinor, env.TAX_RATE_BASIS_POINTS);
  if (totals.totalAmount <= 0) throw badRequest('This module has no payable amount', 'NOT_PURCHASABLE');

  // Reuse an open order for the same module and price instead of piling up unpaid ones.
  const open = await Order.find({ userId, 'items.moduleId': module._id, status: { $in: UNPAID } }).sort({ createdAt: -1 });
  for (const existing of open) {
    const fresh = Date.now() - existing.createdAt.getTime() < ORDER_REUSE_WINDOW_MS;
    if (fresh && existing.totalAmount === totals.totalAmount && existing.currency === module.currency) return existing;
    // Stale or the price changed. A late payment on a cancelled order still grants access.
    await Order.updateOne({ _id: existing._id, status: { $in: UNPAID } }, { $set: { status: 'cancelled' } });
  }

  const _id = new Types.ObjectId();
  return Order.create({
    _id,
    userId,
    items: [
      {
        moduleId: module._id,
        moduleSlug: module.slug,
        moduleName: module.name,
        quantity: 1,
        unitPrice: module.priceMinor,
      },
    ],
    ...totals,
    taxRateBasisPoints: env.TAX_RATE_BASIS_POINTS,
    currency: module.currency,
    billingType: module.billingType,
    status: 'created',
    receipt: `lo_${_id.toString()}`,
  });
}

export async function getOrderForUser(userId: Types.ObjectId, orderId: Types.ObjectId): Promise<OrderDoc> {
  const order = await Order.findOne({ _id: orderId, userId });
  if (!order) throw notFound('Order not found');
  return order;
}

export async function getOrderView(userId: Types.ObjectId, orderId: Types.ObjectId) {
  const order = await getOrderForUser(userId, orderId);
  return toPublicOrder(order, await latestPayment(order._id));
}

export async function listOrderViews(userId: Types.ObjectId) {
  const orders = await Order.find({ userId }).sort({ createdAt: -1 }).limit(100);
  const payments = await Payment.find({ orderId: { $in: orders.map((o) => o._id) } }).sort({ createdAt: 1 });
  const byOrder = new Map(payments.map((p) => [p.orderId.toString(), p])); // later rows overwrite earlier
  return orders.map((o) => toPublicOrder(o, byOrder.get(o.id)));
}

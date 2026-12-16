import type { QueryFilter, Types } from 'mongoose';
import { notFound } from '../../common/errors.js';
import { Order, type OrderRecord, type OrderStatus } from '../orders/order.model.js';
import { toPublicOrder } from '../orders/order.service.js';
import { Payment } from '../payments/payment.model.js';
import { User } from '../users/user.model.js';
import { escapeRegex } from './admin.helpers.js';

export async function listOrders(q: { page: number; limit: number; status?: OrderStatus | undefined; userId?: Types.ObjectId | undefined; search?: string | undefined }) {
  const filter: QueryFilter<OrderRecord> = {};
  if (q.status) filter.status = q.status;
  if (q.userId) filter.userId = q.userId;
  if (q.search) filter.receipt = new RegExp(escapeRegex(q.search), 'i');
  const [rows, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit),
    Order.countDocuments(filter),
  ]);
  const [users, payments] = await Promise.all([
    User.find({ _id: { $in: rows.map((o) => o.userId) } }).select('email name').lean(),
    Payment.find({ orderId: { $in: rows.map((o) => o._id) } }).sort({ createdAt: -1 }),
  ]);
  const u = new Map(users.map((x) => [String(x._id), x]));
  const latest = new Map<string, (typeof payments)[number]>();
  for (const p of payments) if (!latest.has(String(p.orderId))) latest.set(String(p.orderId), p);
  return {
    total,
    page: q.page,
    limit: q.limit,
    orders: rows.map((o) => ({
      ...toPublicOrder(o, latest.get(o.id)),
      userId: String(o.userId),
      userEmail: u.get(String(o.userId))?.email ?? null,
    })),
  };
}

export async function getOrder(id: Types.ObjectId) {
  const order = await Order.findById(id);
  if (!order) throw notFound('Order not found');
  const [user, payments] = await Promise.all([
    User.findById(order.userId).select('email name').lean(),
    Payment.find({ orderId: order._id }).sort({ createdAt: -1 }),
  ]);
  return {
    ...toPublicOrder(order, payments[0] ?? null),
    userId: String(order.userId),
    userEmail: user?.email ?? null,
    userName: user?.name ?? null,
    paymentAttempts: payments.length,
  };
}

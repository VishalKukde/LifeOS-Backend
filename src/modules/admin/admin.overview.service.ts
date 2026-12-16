import { hasPermission, PERMISSIONS } from '../roles/permissions.js';
import { Order } from '../orders/order.model.js';
import { User } from '../users/user.model.js';
import { Entitlement } from '../entitlements/entitlement.model.js';
import { AuditLog } from './audit.model.js';

/** Only counts the caller is allowed to see are computed and returned. */
export async function getOverview(permissions: readonly string[]) {
  const can = (p: string) => hasPermission(permissions, p);
  const out: Record<string, unknown> = {};
  const jobs: Promise<void>[] = [];
  if (can(PERMISSIONS.USERS_READ)) {
    jobs.push(
      Promise.all([User.countDocuments(), User.countDocuments({ status: { $ne: 'active' } })]).then(([total, inactive]) => {
        out.users = { total, inactive };
      }),
    );
  }
  if (can(PERMISSIONS.ORDERS_READ)) {
    jobs.push(
      Promise.all([
        Order.countDocuments({ status: 'paid' }),
        Order.countDocuments({ status: { $in: ['created', 'pending_payment'] } }),
        Order.aggregate<{ total: number }>([{ $match: { status: 'paid' } }, { $group: { _id: null, total: { $sum: '$totalAmount' } } }]),
      ]).then(([paid, open, revenue]) => {
        // Integer paise, reported per currency-agnostic total; the UI formats it.
        out.orders = { paid, open, paidTotalMinor: revenue[0]?.total ?? 0 };
      }),
    );
  }
  if (can(PERMISSIONS.ENTITLEMENTS_MANAGE)) {
    jobs.push(Entitlement.countDocuments({ status: 'active', source: 'admin_grant' }).then((n) => void (out.entitlements = { adminGrants: n })));
  }
  if (can(PERMISSIONS.AUDIT_READ)) {
    jobs.push(AuditLog.countDocuments({ createdAt: { $gte: new Date(Date.now() - 7 * 864e5) } }).then((n) => void (out.audit = { last7Days: n })));
  }
  await Promise.all(jobs);
  return out;
}

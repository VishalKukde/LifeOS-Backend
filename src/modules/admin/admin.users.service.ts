import type { Request } from 'express';
import type { QueryFilter, Types } from 'mongoose';
import { badRequest, forbidden, notFound } from '../../common/errors.js';
import { Entitlement } from '../entitlements/entitlement.model.js';
import { Role } from '../roles/role.model.js';
import { ROLE_KEYS } from '../roles/permissions.js';
import { revokeAllSessions } from '../sessions/session.service.js';
import { User, type UserDoc, type UserRecord, type UserStatus } from '../users/user.model.js';
import { recordAudit } from './audit.service.js';
import { assertHoldsAll, escapeRegex, isSuperAdmin, KNOWN_PERMISSIONS, symmetricDifference } from './admin.helpers.js';

export function toAdminUser(u: UserDoc | (UserRecord & { _id: Types.ObjectId })) {
  return {
    id: String(u._id),
    email: u.email,
    name: u.name,
    role: u.role,
    permissions: u.permissions,
    status: u.status,
    emailVerified: u.emailVerified,
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: (u as { createdAt?: Date }).createdAt ?? null,
  };
}

export async function listUsers(q: { page: number; limit: number; search?: string | undefined; role?: string | undefined; status?: UserStatus | undefined }) {
  const filter: QueryFilter<UserRecord> = {};
  if (q.role) filter.role = q.role;
  if (q.status) filter.status = q.status;
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ email: rx }, { name: rx }];
  }
  const [rows, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    User.countDocuments(filter),
  ]);
  return { total, page: q.page, limit: q.limit, users: rows.map(toAdminUser) };
}

async function loadUser(id: Types.ObjectId): Promise<UserDoc> {
  const user = await User.findById(id);
  if (!user) throw notFound('User not found');
  return user;
}

export async function getUser(id: Types.ObjectId) {
  const user = await loadUser(id);
  const entitlements = await Entitlement.countDocuments({ userId: id, status: 'active' });
  return { ...toAdminUser(user), activeEntitlements: entitlements };
}

/** Rules shared by every change to another person's account. */
function assertCanManage(req: Request, target: UserDoc): void {
  const actor = req.auth!.user;
  if (target.id === actor.id) {
    throw forbidden('You cannot change your own account here', 'SELF_MODIFICATION');
  }
  // Super Admin accounts are never changed through the API.
  if (isSuperAdmin(target.role)) {
    throw forbidden('Super Admin accounts cannot be changed here', 'PROTECTED_ACCOUNT');
  }
}

export async function setUserStatus(req: Request, id: Types.ObjectId, status: UserStatus, reason: string) {
  const target = await loadUser(id);
  assertCanManage(req, target);
  const before = { status: target.status };
  if (target.status === status) throw badRequest(`Account is already ${status}`, 'NO_CHANGE');
  target.status = status;
  await target.save();
  // A suspended or disabled account must lose access immediately, not at token expiry.
  if (status !== 'active') await revokeAllSessions(target._id, 'account_' + status);
  await recordAudit(req, {
    action: 'user.status_changed',
    targetType: 'user',
    targetId: target.id,
    reason,
    before,
    after: { status },
  });
  return toAdminUser(target);
}

export async function setUserAccess(
  req: Request,
  id: Types.ObjectId,
  change: { role?: string | undefined; permissions?: string[] | undefined },
  reason: string,
) {
  const target = await loadUser(id);
  assertCanManage(req, target);

  const before = { role: target.role, permissions: [...target.permissions] };
  const nextRole = change.role ?? target.role;
  const nextPermissions = change.permissions ? [...new Set(change.permissions)] : [...target.permissions];

  if (nextRole === ROLE_KEYS.SUPER_ADMIN) {
    throw forbidden('Super Admin cannot be assigned through the API', 'PROTECTED_ROLE');
  }
  if (!(await Role.exists({ key: nextRole }))) throw badRequest('Unknown role', 'UNKNOWN_ROLE');
  const unknown = nextPermissions.filter((p) => !KNOWN_PERMISSIONS.includes(p));
  if (unknown.length) throw badRequest(`Unknown permission: ${unknown.join(', ')}`, 'UNKNOWN_PERMISSION');

  // Escalation guard: only permissions the caller holds may be added or removed.
  assertHoldsAll(req, symmetricDifference(before.permissions, nextPermissions));
  if (nextRole !== before.role) {
    const [oldRole, newRole] = await Promise.all([Role.findOne({ key: before.role }).lean(), Role.findOne({ key: nextRole }).lean()]);
    assertHoldsAll(req, symmetricDifference(oldRole?.permissions ?? [], newRole?.permissions ?? []));
  }

  if (nextRole === before.role && symmetricDifference(before.permissions, nextPermissions).length === 0) {
    throw badRequest('Nothing to change', 'NO_CHANGE');
  }
  target.role = nextRole;
  target.permissions = nextPermissions;
  await target.save();
  await recordAudit(req, {
    action: 'user.access_changed',
    targetType: 'user',
    targetId: target.id,
    reason,
    before,
    after: { role: nextRole, permissions: nextPermissions },
  });
  return toAdminUser(target);
}

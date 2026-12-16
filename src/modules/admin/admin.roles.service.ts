import type { Request } from 'express';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors.js';
import { Role } from '../roles/role.model.js';
import { User } from '../users/user.model.js';
import { recordAudit } from './audit.service.js';
import { assertHoldsAll, KNOWN_PERMISSIONS } from './admin.helpers.js';

const view = (r: { key: string; name: string; permissions: string[]; isSystem: boolean }) => ({
  key: r.key,
  name: r.name,
  permissions: r.permissions,
  isSystem: r.isSystem,
});

export async function listRoles() {
  const [roles, counts] = await Promise.all([
    Role.find().sort({ isSystem: -1, key: 1 }).lean(),
    User.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$role', n: { $sum: 1 } } }]),
  ]);
  const byRole = new Map(counts.map((c) => [c._id, c.n]));
  return roles.map((r) => ({ ...view(r), userCount: byRole.get(r.key) ?? 0 }));
}

function checkPermissions(req: Request, permissions: string[]): string[] {
  const unique = [...new Set(permissions)];
  const unknown = unique.filter((p) => !KNOWN_PERMISSIONS.includes(p));
  if (unknown.length) throw badRequest(`Unknown permission: ${unknown.join(', ')}`, 'UNKNOWN_PERMISSION');
  assertHoldsAll(req, unique);
  return unique;
}

export async function createRole(req: Request, input: { key: string; name: string; permissions: string[] }) {
  const permissions = checkPermissions(req, input.permissions);
  if (await Role.exists({ key: input.key })) throw conflict('A role with this key already exists', 'ROLE_EXISTS');
  const role = await Role.create({ key: input.key, name: input.name, permissions, isSystem: false });
  await recordAudit(req, { action: 'role.created', targetType: 'role', targetId: role.key, after: view(role) });
  return view(role);
}

export async function updateRole(req: Request, key: string, input: { name?: string | undefined; permissions?: string[] | undefined }) {
  const role = await Role.findOne({ key });
  if (!role) throw notFound('Role not found');
  if (role.isSystem) throw forbidden('Built-in roles cannot be edited', 'SYSTEM_ROLE');
  const before = view(role);
  if (input.name !== undefined) role.name = input.name;
  if (input.permissions) {
    const next = checkPermissions(req, input.permissions);
    // Removing a permission the caller lacks is also an escalation of their reach, so check both ways.
    assertHoldsAll(req, role.permissions);
    role.permissions = next;
  }
  await role.save();
  await recordAudit(req, { action: 'role.updated', targetType: 'role', targetId: role.key, before, after: view(role) });
  return view(role);
}

export async function deleteRole(req: Request, key: string) {
  const role = await Role.findOne({ key });
  if (!role) throw notFound('Role not found');
  if (role.isSystem) throw forbidden('Built-in roles cannot be deleted', 'SYSTEM_ROLE');
  if (await User.exists({ role: key })) throw conflict('Reassign the users with this role first', 'ROLE_IN_USE');
  const before = view(role);
  await role.deleteOne();
  await recordAudit(req, { action: 'role.deleted', targetType: 'role', targetId: key, before });
}

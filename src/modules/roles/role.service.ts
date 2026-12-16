import { Role } from './role.model.js';
import { ALL_PERMISSIONS, ROLE_KEYS } from './permissions.js';

const SYSTEM_ROLES = [
  { key: ROLE_KEYS.SUPER_ADMIN, name: 'Super Admin', permissions: [ALL_PERMISSIONS] },
  // Admins hold no permissions by default; Super Admin grants them per user.
  { key: ROLE_KEYS.ADMIN, name: 'Admin', permissions: [] as string[] },
  { key: ROLE_KEYS.USER, name: 'User', permissions: [] as string[] },
];

/** Idempotent: creates the built-in roles if missing. Safe to call on every startup. */
export async function ensureSystemRoles(): Promise<void> {
  for (const role of SYSTEM_ROLES) {
    await Role.updateOne(
      { key: role.key },
      { $setOnInsert: { permissions: role.permissions }, $set: { name: role.name, isSystem: true } },
      { upsert: true },
    );
  }
  // Super Admin always keeps the wildcard.
  await Role.updateOne({ key: ROLE_KEYS.SUPER_ADMIN }, { $set: { permissions: [ALL_PERMISSIONS] } });
}

/** Role permissions plus any explicit per-user grants. */
export async function getEffectivePermissions(
  roleKey: string,
  userPermissions: readonly string[],
): Promise<string[]> {
  const role = await Role.findOne({ key: roleKey }).lean();
  return [...new Set([...(role?.permissions ?? []), ...userPermissions])];
}

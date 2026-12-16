/** Wildcard held only by the Super Admin role. */
export const ALL_PERMISSIONS = '*';

/**
 * Permission catalogue. New permissions are added here; roles and users reference
 * them by string, so adding one never requires a schema change.
 */
export const PERMISSIONS = {
  USERS_READ: 'users:read',
  USERS_MANAGE: 'users:manage',
  ROLES_MANAGE: 'roles:manage',
  MODULES_MANAGE: 'modules:manage',
  ORDERS_READ: 'orders:read',
  ENTITLEMENTS_MANAGE: 'entitlements:manage',
  AUDIT_READ: 'audit:read',
  SETTINGS_MANAGE: 'settings:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_KEYS = { SUPER_ADMIN: 'super_admin', ADMIN: 'admin', USER: 'user' } as const;

export function hasPermission(granted: readonly string[], required: string): boolean {
  return granted.includes(ALL_PERMISSIONS) || granted.includes(required);
}

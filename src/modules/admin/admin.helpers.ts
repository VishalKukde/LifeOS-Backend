import type { Request } from 'express';
import { hasPermission, PERMISSIONS, ROLE_KEYS } from '../roles/permissions.js';
import { forbidden } from '../../common/errors.js';

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const KNOWN_PERMISSIONS: readonly string[] = Object.values(PERMISSIONS);

/** The caller can only hand out or take away permissions they hold themselves. */
export function assertHoldsAll(req: Request, permissions: readonly string[]): void {
  const held = req.auth!.permissions;
  const missing = permissions.filter((p) => !hasPermission(held, p));
  if (missing.length) {
    throw forbidden('You cannot change permissions you do not hold yourself', 'PERMISSION_ESCALATION');
  }
}

export const isSuperAdmin = (role: string) => role === ROLE_KEYS.SUPER_ADMIN;

export const symmetricDifference = (a: readonly string[], b: readonly string[]): string[] => {
  const sa = new Set(a);
  const sb = new Set(b);
  return [...sa].filter((x) => !sb.has(x)).concat([...sb].filter((x) => !sa.has(x)));
};

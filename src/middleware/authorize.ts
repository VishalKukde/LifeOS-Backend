import type { RequestHandler } from 'express';
import '../common/auth-context.js';
import { forbidden, unauthorized } from '../common/errors.js';
import { hasPermission } from '../modules/roles/permissions.js';

/** Use after `authenticate`. Allows any of the given role keys. */
export const requireRole =
  (...roles: string[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw unauthorized();
    if (!roles.includes(req.auth.user.role)) throw forbidden();
    next();
  };

/** Use after `authenticate`. Requires every listed permission (Super Admin's wildcard satisfies all). */
export const requirePermission =
  (...required: string[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw unauthorized();
    const granted = req.auth.permissions;
    if (!required.every((p) => hasPermission(granted, p))) throw forbidden();
    next();
  };

/** Use after `authenticate`. Allows a caller who holds at least one of the listed permissions. */
export const requireAnyPermission =
  (...anyOf: string[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw unauthorized();
    const granted = req.auth.permissions;
    if (!anyOf.some((p) => hasPermission(granted, p))) throw forbidden();
    next();
  };

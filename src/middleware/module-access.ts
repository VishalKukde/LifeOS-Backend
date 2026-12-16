import type { Request, RequestHandler } from 'express';
import '../common/auth-context.js';
import { forbidden, notFound, unauthorized } from '../common/errors.js';
import { findModuleBySlug } from '../modules/module-catalogue/module.service.js';
import { getAccess } from '../modules/entitlements/entitlement.service.js';

/**
 * Use after `authenticate` on every route that belongs to a paid/entitled module.
 *
 * Authorization is by entitlement only. A role (even Super Admin) does not grant access to a
 * module: access must come from an active entitlement.
 */
export const requireModuleAccess =
  (slug: string | ((req: Request) => string)): RequestHandler =>
  async (req, _res, next) => {
    if (!req.auth) throw unauthorized();
    const moduleSlug = typeof slug === 'function' ? slug(req) : slug;

    const module = await findModuleBySlug(moduleSlug);
    if (!module) throw notFound('Module not found');
    if (!module.isPublished) throw forbidden('This module is not available', 'MODULE_UNAVAILABLE');

    const access = await getAccess(req.auth.user._id, module._id);
    if (access.state !== 'active') {
      throw forbidden(`You do not have access to ${module.name}`, 'MODULE_LOCKED');
    }
    next();
  };

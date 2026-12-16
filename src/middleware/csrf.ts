import type { RequestHandler } from 'express';
import { forbidden } from '../common/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'lifeos';

/**
 * CSRF defence for cookie-authenticated requests: state-changing requests must carry a custom
 * header. Browsers cannot attach custom headers cross-origin without a CORS preflight, and our
 * strict CORS allowlist rejects that preflight for foreign origins. Combined with SameSite cookies.
 */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.get(CSRF_HEADER) !== CSRF_VALUE) {
    throw forbidden('Missing or invalid request header', 'CSRF_REJECTED');
  }
  next();
};

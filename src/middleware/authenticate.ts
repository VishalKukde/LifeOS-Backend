import type { RequestHandler } from 'express';
import '../common/auth-context.js';
import { forbidden, unauthorized } from '../common/errors.js';
import { verifyAccessToken } from '../modules/auth/token.service.js';
import { isSessionActive } from '../modules/sessions/session.service.js';
import { User } from '../modules/users/user.model.js';
import { getEffectivePermissions } from '../modules/roles/role.service.js';

export const ACCESS_COOKIE = 'access_token';

function extractToken(req: Parameters<RequestHandler>[0]): string | undefined {
  const cookie = req.cookies?.[ACCESS_COOKIE];
  if (typeof cookie === 'string' && cookie) return cookie;
  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) return header.slice(7);
  return undefined;
}

/**
 * Requires a valid access token, a live (unrevoked, unexpired) session and an active account.
 * Role and status are re-read from the database on every request, never trusted from the token.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = extractToken(req);
  if (!token) throw unauthorized();

  const payload = verifyAccessToken(token);
  if (!(await isSessionActive(payload.sid, payload.sub))) {
    throw unauthorized('Session expired', 'SESSION_REVOKED');
  }
  const user = await User.findById(payload.sub);
  if (!user) throw unauthorized();
  if (user.status !== 'active') throw forbidden('This account is not active', 'ACCOUNT_INACTIVE');

  req.auth = {
    user,
    sessionId: payload.sid,
    permissions: await getEffectivePermissions(user.role, user.permissions),
  };
  next();
};

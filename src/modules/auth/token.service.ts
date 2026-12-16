import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { unauthorized } from '../../common/errors.js';

export interface AccessTokenPayload {
  /** User id */
  sub: string;
  /** Session id */
  sid: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    if (typeof decoded === 'string' || typeof decoded.sub !== 'string' || typeof decoded.sid !== 'string') {
      throw new Error('malformed');
    }
    return { sub: decoded.sub, sid: decoded.sid };
  } catch {
    throw unauthorized('Invalid or expired token', 'INVALID_TOKEN');
  }
}

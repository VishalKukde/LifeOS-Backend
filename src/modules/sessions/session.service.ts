import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { unauthorized } from '../../common/errors.js';
import { hashToken, randomToken, safeEqual } from '../../utils/crypto.js';
import { parseDurationMs } from '../../utils/duration.js';
import { Session, type SessionDoc } from './session.model.js';

export interface SessionMeta {
  userAgent?: string | undefined;
  ip?: string | undefined;
}

const refreshTtlMs = () => parseDurationMs(env.JWT_REFRESH_EXPIRES_IN);

/** Refresh token format: "<sessionId>.<secret>". Only a keyed hash of the secret is stored. */
export async function createSession(userId: Types.ObjectId | string, meta: SessionMeta) {
  const secret = randomToken();
  const session = await Session.create({
    userId,
    secretHash: hashToken(secret),
    expiresAt: new Date(Date.now() + refreshTtlMs()),
    userAgent: meta.userAgent?.slice(0, 300),
    ip: meta.ip,
    lastUsedAt: new Date(),
  });
  return { session, refreshToken: `${session.id}.${secret}` };
}

function parseRefreshToken(token: string): { sessionId: string; secret: string } | null {
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const sessionId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!Types.ObjectId.isValid(sessionId) || !secret) return null;
  return { sessionId, secret };
}

/**
 * Validates a refresh token and rotates it. Presenting an already-rotated secret is treated
 * as token theft and revokes the whole session.
 */
export async function rotateSession(
  refreshToken: string,
): Promise<{ session: SessionDoc; refreshToken: string }> {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) throw unauthorized('Invalid session', 'INVALID_REFRESH_TOKEN');

  const session = await Session.findById(parsed.sessionId);
  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
    throw unauthorized('Session expired', 'INVALID_REFRESH_TOKEN');
  }
  if (!safeEqual(hashToken(parsed.secret), session.secretHash)) {
    await revokeSession(session.id, 'refresh_token_reuse');
    logger.warn({ sessionId: session.id }, 'Refresh token reuse detected; session revoked');
    throw unauthorized('Session expired', 'INVALID_REFRESH_TOKEN');
  }

  const nextSecret = randomToken();
  // Compare-and-swap so two concurrent refreshes cannot both succeed.
  const rotated = await Session.findOneAndUpdate(
    { _id: session._id, secretHash: session.secretHash, revokedAt: { $exists: false } },
    {
      $set: {
        secretHash: hashToken(nextSecret),
        lastUsedAt: new Date(),
        expiresAt: new Date(Date.now() + refreshTtlMs()),
      },
    },
    { returnDocument: 'after' },
  );
  if (!rotated) throw unauthorized('Session expired', 'INVALID_REFRESH_TOKEN');
  return { session: rotated, refreshToken: `${rotated.id}.${nextSecret}` };
}

export async function revokeSession(sessionId: string, reason = 'logout'): Promise<void> {
  await Session.updateOne(
    { _id: sessionId, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
  );
}

/** Revokes the session referenced by a refresh token, without requiring it to be valid. */
export async function revokeByRefreshToken(refreshToken: string): Promise<void> {
  const parsed = parseRefreshToken(refreshToken);
  if (parsed) await revokeSession(parsed.sessionId);
}

export async function revokeAllSessions(userId: Types.ObjectId | string, reason = 'logout_all') {
  await Session.updateMany(
    { userId, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
  );
}

/** True when the session exists, belongs to the user, is not revoked and has not expired. */
export async function isSessionActive(sessionId: string, userId: string): Promise<boolean> {
  if (!Types.ObjectId.isValid(sessionId)) return false;
  const session = await Session.findOne({
    _id: sessionId,
    userId,
    revokedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
  })
    .select('_id')
    .lean();
  return session !== null;
}

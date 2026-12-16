import bcrypt from 'bcrypt';
import { env } from '../../config/env.js';
import { conflict, forbidden, unauthorized, badRequest } from '../../common/errors.js';
import { hashToken, randomToken } from '../../utils/crypto.js';
import { User, type UserDoc } from '../users/user.model.js';
import { findByEmail, hashPassword, toPublicUser, verifyPassword } from '../users/user.service.js';
import { getEffectivePermissions } from '../roles/role.service.js';
import {
  createSession,
  revokeAllSessions,
  revokeByRefreshToken,
  rotateSession,
  revokeSession,
  type SessionMeta,
} from '../sessions/session.service.js';
import { grantDefaultEntitlements } from '../entitlements/entitlement.service.js';
import { getSettings } from '../admin/settings.service.js';
import { PasswordReset } from './password-reset.model.js';
import { signAccessToken } from './token.service.js';
import { sendMail } from './mailer.js';

const RESET_TTL_MS = 30 * 60 * 1000;

export interface AuthResult {
  user: ReturnType<typeof toPublicUser>;
  accessToken: string;
  refreshToken: string;
}

async function issueTokens(user: UserDoc, sessionId: string, refreshToken: string): Promise<AuthResult> {
  const permissions = await getEffectivePermissions(user.role, user.permissions);
  return {
    user: toPublicUser(user, permissions),
    accessToken: signAccessToken({ sub: user.id, sid: sessionId }),
    refreshToken,
  };
}

async function startSession(user: UserDoc, meta: SessionMeta): Promise<AuthResult> {
  const { session, refreshToken } = await createSession(user._id, meta);
  return issueTokens(user, session.id, refreshToken);
}

export async function signup(
  input: { name: string; email: string; password: string },
  meta: SessionMeta,
): Promise<AuthResult> {
  if (!(await getSettings()).signupEnabled) {
    throw forbidden('New sign-ups are currently closed', 'SIGNUP_DISABLED');
  }
  if (await findByEmail(input.email)) {
    throw conflict('An account with this email already exists', 'EMAIL_IN_USE');
  }
  let user: UserDoc;
  try {
    user = await User.create({
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      role: 'user', // never taken from the client
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw conflict('An account with this email already exists', 'EMAIL_IN_USE');
    }
    throw err;
  }
  // Default module access is a real database record, not a frontend condition.
  await grantDefaultEntitlements(user._id);
  return startSession(user, meta);
}

let dummyHash: Promise<string> | undefined;
/** Compared against when the email is unknown so response timing does not reveal accounts. */
const getDummyHash = () => (dummyHash ??= bcrypt.hash('not-a-real-password', env.BCRYPT_SALT_ROUNDS));

export async function login(
  input: { email: string; password: string },
  meta: SessionMeta,
): Promise<AuthResult> {
  const user = await findByEmail(input.email, true);
  const hash = user?.passwordHash ?? (await getDummyHash());
  const passwordOk = await verifyPassword(input.password, hash);
  if (!user || !passwordOk) {
    throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }
  if (user.status !== 'active') {
    throw forbidden('This account is not active', 'ACCOUNT_INACTIVE');
  }
  user.lastLoginAt = new Date();
  await user.save();
  return startSession(user, meta);
}

export async function refresh(refreshToken: string): Promise<AuthResult> {
  const { session, refreshToken: nextToken } = await rotateSession(refreshToken);
  const user = await User.findById(session.userId);
  if (!user || user.status !== 'active') {
    await revokeSession(session.id, 'account_inactive');
    throw unauthorized('Session expired', 'INVALID_REFRESH_TOKEN');
  }
  return issueTokens(user, session.id, nextToken);
}

export async function logout(refreshToken: string | undefined): Promise<void> {
  if (refreshToken) await revokeByRefreshToken(refreshToken);
}

export async function logoutAll(user: UserDoc): Promise<void> {
  await revokeAllSessions(user._id);
}

/** Always resolves the same way so callers cannot learn whether an email is registered. */
export async function forgotPassword(email: string): Promise<void> {
  const user = await findByEmail(email);
  if (!user || user.status !== 'active') return;

  await PasswordReset.deleteMany({ userId: user._id, usedAt: { $exists: false } });
  const token = randomToken();
  await PasswordReset.create({
    userId: user._id,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + RESET_TTL_MS),
  });
  const link = `${env.FRONTEND_URL}/reset-password?token=${encodeURIComponent(token)}`;
  await sendMail({
    to: user.email,
    subject: 'Reset your LifeOS password',
    text: `Use this link to reset your password. It expires in 30 minutes and can be used once.\n\n${link}\n\nIf you did not request this, you can ignore this email.`,
  });
}

export async function resetPassword(token: string, password: string): Promise<void> {
  // Atomically claim the token so it can only be used once, even under concurrent requests.
  const record = await PasswordReset.findOneAndUpdate(
    { tokenHash: hashToken(token), usedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
  );
  if (!record) throw badRequest('This reset link is invalid or has expired', 'INVALID_RESET_TOKEN');

  const user = await User.findById(record.userId);
  if (!user) throw badRequest('This reset link is invalid or has expired', 'INVALID_RESET_TOKEN');
  user.passwordHash = await hashPassword(password);
  await user.save();
  await revokeAllSessions(user._id, 'password_reset');
}

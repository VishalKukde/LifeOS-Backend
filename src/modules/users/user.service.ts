import bcrypt from 'bcrypt';
import { env } from '../../config/env.js';
import { User, type UserDoc } from './user.model.js';

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, env.BCRYPT_SALT_ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function findByEmail(email: string, withPassword = false) {
  const query = User.findOne({ email: email.toLowerCase() });
  return withPassword ? query.select('+passwordHash') : query;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  emailVerified: boolean;
  permissions: string[];
}

/** Safe shape for API responses: never includes the password hash. */
export function toPublicUser(user: UserDoc, effectivePermissions: string[]): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    emailVerified: user.emailVerified,
    permissions: effectivePermissions,
  };
}

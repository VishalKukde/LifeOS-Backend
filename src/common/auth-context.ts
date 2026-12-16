import type { UserDoc } from '../modules/users/user.model.js';

export interface AuthContext {
  user: UserDoc;
  sessionId: string;
  /** Role permissions plus explicit per-user grants. */
  permissions: string[];
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

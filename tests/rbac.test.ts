import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

let app: express.Express;
let tokens: Record<'user' | 'adminNone' | 'adminRead' | 'superAdmin', string>;

async function tokenFor(overrides: { role: string; permissions?: string[]; email: string }) {
  const { User } = await import('../src/modules/users/user.model.js');
  const { createSession } = await import('../src/modules/sessions/session.service.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const user = await User.create({ name: 'T', passwordHash: 'x', permissions: [], ...overrides });
  const { session } = await createSession(user._id, {});
  return signAccessToken({ sub: user.id, sid: session.id });
}

beforeAll(async () => {
  await startTestDb();
  const { authenticate } = await import('../src/middleware/authenticate.js');
  const { requirePermission, requireRole } = await import('../src/middleware/authorize.js');
  const { errorHandler } = await import('../src/middleware/error.middleware.js');
  const { ensureSystemRoles } = await import('../src/modules/roles/role.service.js');
  const { PERMISSIONS } = await import('../src/modules/roles/permissions.js');
  await syncIndexes();
  await ensureSystemRoles();

  tokens = {
    user: await tokenFor({ role: 'user', email: 'u@example.com' }),
    adminNone: await tokenFor({ role: 'admin', email: 'a0@example.com' }),
    adminRead: await tokenFor({ role: 'admin', email: 'a1@example.com', permissions: [PERMISSIONS.USERS_READ] }),
    superAdmin: await tokenFor({ role: 'super_admin', email: 's@example.com' }),
  };

  app = express();
  app.use(cookieParser());
  app.get('/admin-only', authenticate, requireRole('admin', 'super_admin'), (_req, res) => void res.json({ ok: true }));
  app.get('/users', authenticate, requirePermission(PERMISSIONS.USERS_READ), (_req, res) => void res.json({ ok: true }));
  app.get('/settings', authenticate, requirePermission(PERMISSIONS.SETTINGS_MANAGE), (_req, res) => void res.json({ ok: true }));
  app.use(errorHandler);
});

afterAll(stopTestDb);

const get = (path: string, token?: string) => {
  const r = request(app).get(path);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

describe('requireRole', () => {
  it('401 when unauthenticated', async () => expect((await get('/admin-only')).status).toBe(401));
  it('403 for a plain user', async () => expect((await get('/admin-only', tokens.user)).status).toBe(403));
  it('allows admin and super admin', async () => {
    expect((await get('/admin-only', tokens.adminNone)).status).toBe(200);
    expect((await get('/admin-only', tokens.superAdmin)).status).toBe(200);
  });
});

describe('requirePermission', () => {
  it('an admin has no permissions unless explicitly granted', async () => {
    expect((await get('/users', tokens.adminNone)).status).toBe(403);
    expect((await get('/users', tokens.adminRead)).status).toBe(200);
  });

  it('a granted permission does not imply others', async () => {
    expect((await get('/settings', tokens.adminRead)).status).toBe(403);
  });

  it('super admin satisfies every permission', async () => {
    expect((await get('/users', tokens.superAdmin)).status).toBe(200);
    expect((await get('/settings', tokens.superAdmin)).status).toBe(200);
  });

  it('a plain user is denied', async () => {
    expect((await get('/users', tokens.user)).status).toBe(403);
  });
});

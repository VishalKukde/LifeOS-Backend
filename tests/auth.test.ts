import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

vi.mock('../src/modules/auth/mailer.js', () => ({ sendMail: vi.fn(async () => undefined) }));

import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

let app: Express;
let sendMail: ReturnType<typeof vi.fn>;
let User: typeof import('../src/modules/users/user.model.js').User;
let Session: typeof import('../src/modules/sessions/session.model.js').Session;
let counter = 0;

const API = '/api/v1';
const PASSWORD = 'Sup3rSecret1';
const uniqueEmail = () => `user${++counter}@example.com`;

/** A cookie-keeping client that sends the CSRF header like our frontend does. */
const client = () => request.agent(app).set('X-Requested-With', 'lifeos');

async function signupUser(email = uniqueEmail()) {
  const agent = client();
  const res = await agent.post(`${API}/auth/signup`).send({ name: 'Test User', email, password: PASSWORD });
  return { agent, email, res };
}

const cookieValue = (res: request.Response, name: string): string | undefined => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
  return raw?.split(';')[0]?.slice(name.length + 1);
};

beforeAll(async () => {
  await startTestDb();
  const { createApp } = await import('../src/app.js');
  ({ User } = await import('../src/modules/users/user.model.js'));
  ({ Session } = await import('../src/modules/sessions/session.model.js'));
  const { ensureSystemRoles } = await import('../src/modules/roles/role.service.js');
  ({ sendMail } = (await import('../src/modules/auth/mailer.js')) as unknown as {
    sendMail: ReturnType<typeof vi.fn>;
  });
  await syncIndexes();
  await ensureSystemRoles();
  app = createApp();
});

afterAll(stopTestDb);

describe('signup', () => {
  it('creates an account, sets HttpOnly cookies and never returns tokens or hashes', async () => {
    const { res, email } = await signupUser();
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ email, role: 'user', status: 'active' });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|accessToken|refreshToken/);

    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies.some((c) => c.startsWith('access_token=') && /HttpOnly/i.test(c))).toBe(true);
    expect(cookies.some((c) => c.startsWith('refresh_token=') && /HttpOnly/i.test(c))).toBe(true);
  });

  it('stores a bcrypt hash, not the password', async () => {
    const { email } = await signupUser();
    const user = await User.findOne({ email }).select('+passwordHash');
    expect(user?.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(user?.passwordHash).not.toContain(PASSWORD);
  });

  it('ignores a client-supplied role', async () => {
    const res = await client()
      .post(`${API}/auth/signup`)
      .send({ name: 'Sneaky', email: uniqueEmail(), password: PASSWORD, role: 'super_admin' });
    expect(res.status).toBe(201);
    expect(res.body.data.user.role).toBe('user');
  });

  it('rejects duplicate emails and weak passwords', async () => {
    const { email } = await signupUser();
    const dup = await client().post(`${API}/auth/signup`).send({ name: 'x', email, password: PASSWORD });
    expect(dup.status).toBe(409);
    const weak = await client().post(`${API}/auth/signup`).send({ name: 'x', email: uniqueEmail(), password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.code).toBe('VALIDATION_ERROR');
  });
});

describe('login', () => {
  it('logs in with correct credentials', async () => {
    const { email } = await signupUser();
    const res = await client().post(`${API}/auth/login`).send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(cookieValue(res, 'access_token')).toBeTruthy();
  });

  it('gives the same generic error for a wrong password and an unknown email', async () => {
    const { email } = await signupUser();
    const wrong = await client().post(`${API}/auth/login`).send({ email, password: 'Wrong-pass1' });
    const unknown = await client().post(`${API}/auth/login`).send({ email: uniqueEmail(), password: 'Wrong-pass1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('blocks suspended accounts, including already-issued access tokens', async () => {
    const { agent, email } = await signupUser();
    await User.updateOne({ email }, { status: 'suspended' });
    expect((await agent.get(`${API}/auth/me`)).status).toBe(403);
    const login = await client().post(`${API}/auth/login`).send({ email, password: PASSWORD });
    expect(login.status).toBe(403);
  });
});

describe('protected routes', () => {
  it('rejects unauthenticated requests', async () => {
    expect((await client().get(`${API}/auth/me`)).status).toBe(401);
  });

  it('returns the current user when authenticated', async () => {
    const { agent, email } = await signupUser();
    const res = await agent.get(`${API}/auth/me`);
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(email);
  });

  it('rejects a tampered access token', async () => {
    const res = await client().get(`${API}/auth/me`).set('Authorization', 'Bearer not.a.token');
    expect(res.status).toBe(401);
  });

  it('rejects state-changing requests without the CSRF header', async () => {
    const res = await request(app).post(`${API}/auth/login`).send({ email: 'a@b.co', password: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_REJECTED');
  });
});

describe('refresh token rotation', () => {
  it('issues a new refresh token and invalidates the old one', async () => {
    const { res: signup } = await signupUser();
    const oldRefresh = cookieValue(signup, 'refresh_token')!;

    const rotated = await client().post(`${API}/auth/refresh`).set('Cookie', `refresh_token=${oldRefresh}`);
    expect(rotated.status).toBe(200);
    const newRefresh = cookieValue(rotated, 'refresh_token')!;
    expect(newRefresh).not.toBe(oldRefresh);

    // Replaying the old token is treated as theft: rejected, and the session is revoked.
    const replay = await client().post(`${API}/auth/refresh`).set('Cookie', `refresh_token=${oldRefresh}`);
    expect(replay.status).toBe(401);
    const afterReplay = await client().post(`${API}/auth/refresh`).set('Cookie', `refresh_token=${newRefresh}`);
    expect(afterReplay.status).toBe(401);
  });

  it('rejects a missing or malformed refresh token', async () => {
    expect((await client().post(`${API}/auth/refresh`)).status).toBe(401);
    expect((await client().post(`${API}/auth/refresh`).set('Cookie', 'refresh_token=garbage')).status).toBe(401);
  });

  it('stores only a hash of the refresh secret', async () => {
    const { res } = await signupUser();
    const secret = cookieValue(res, 'refresh_token')!.split('.')[1]!;
    const sessions = await Session.find({}).lean();
    expect(sessions.every((s) => s.secretHash !== secret)).toBe(true);
  });
});

describe('logout', () => {
  it('revokes the session server-side', async () => {
    const { agent, res } = await signupUser();
    const access = cookieValue(res, 'access_token')!;
    expect((await agent.post(`${API}/auth/logout`)).status).toBe(200);
    // The access token is still cryptographically valid but its session is revoked.
    const reuse = await client().get(`${API}/auth/me`).set('Authorization', `Bearer ${access}`);
    expect(reuse.status).toBe(401);
  });

  it('logout-all revokes every session of the user', async () => {
    const { agent, email, res } = await signupUser();
    const otherDevice = client();
    await otherDevice.post(`${API}/auth/login`).send({ email, password: PASSWORD });
    expect((await otherDevice.get(`${API}/auth/me`)).status).toBe(200);

    expect((await agent.post(`${API}/auth/logout-all`)).status).toBe(200);
    expect((await otherDevice.get(`${API}/auth/me`)).status).toBe(401);
    void res;
  });
});

describe('password reset', () => {
  const lastToken = (): string => {
    const call = sendMail.mock.calls.at(-1)?.[0] as { text: string };
    return decodeURIComponent(/token=([^\s&]+)/.exec(call.text)![1]!);
  };

  it('responds identically for unknown emails and sends nothing', async () => {
    sendMail.mockClear();
    const res = await client().post(`${API}/auth/forgot-password`).send({ email: uniqueEmail() });
    expect(res.status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('resets once with a single-use token and revokes existing sessions', async () => {
    const { agent, email } = await signupUser();
    await client().post(`${API}/auth/forgot-password`).send({ email });
    const token = lastToken();

    const newPassword = 'Brand-new-pass9';
    const ok = await client().post(`${API}/auth/reset-password`).send({ token, password: newPassword });
    expect(ok.status).toBe(200);

    const reuse = await client().post(`${API}/auth/reset-password`).send({ token, password: 'Another-pass7' });
    expect(reuse.status).toBe(400);

    expect((await agent.get(`${API}/auth/me`)).status).toBe(401);
    expect((await client().post(`${API}/auth/login`).send({ email, password: PASSWORD })).status).toBe(401);
    expect((await client().post(`${API}/auth/login`).send({ email, password: newPassword })).status).toBe(200);
  });

  it('rejects an expired token', async () => {
    const { email } = await signupUser();
    await client().post(`${API}/auth/forgot-password`).send({ email });
    const token = lastToken();
    const { PasswordReset } = await import('../src/modules/auth/password-reset.model.js');
    await PasswordReset.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
    const res = await client().post(`${API}/auth/reset-password`).send({ token, password: 'Brand-new-pass9' });
    expect(res.status).toBe(400);
  });
});

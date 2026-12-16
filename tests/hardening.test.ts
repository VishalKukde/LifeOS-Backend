import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

let app: Express;
const API = '/api/v1';
const h = { 'X-Requested-With': 'lifeos' };

beforeAll(async () => {
  await startTestDb();
  const { createApp } = await import('../src/app.js');
  await syncIndexes();
  app = createApp();
});
afterAll(stopTestDb);

describe('error handling', () => {
  it('answers malformed JSON with a 400, not a 500', async () => {
    const res = await request(app).post(`${API}/auth/login`).set(h).set('Content-Type', 'application/json').send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, code: 'INVALID_JSON' });
  });

  it('answers an oversized body with a 413', async () => {
    const res = await request(app).post(`${API}/auth/login`).set(h).send({ email: 'a@b.com', password: 'x'.repeat(200_000) });
    expect(res.status).toBe(413);
    expect(res.body.success).toBe(false);
  });

  it('never leaks internals on unknown routes or errors', async () => {
    const res = await request(app).get(`${API}/nope`);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/stack|node_modules|at .*\(/i);
  });

  it('does not reveal the framework', async () => {
    const res = await request(app).get(`${API}/health`);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('input hardening', () => {
  it('rejects NoSQL operator objects where strings are expected', async () => {
    const res = await request(app).post(`${API}/auth/login`).set(h).send({ email: { $ne: '' }, password: { $ne: '' } });
    expect(res.status).toBe(400);
  });

  it('treats operator-looking query keys as inert, never as Mongo operators', async () => {
    const { User } = await import('../src/modules/users/user.model.js');
    const agent = request.agent(app).set(h);
    const email = 'nosql@example.com';
    const signup = await agent.post(`${API}/auth/signup`).send({ name: 'N', email, password: 'Sup3rSecret1' });
    await User.updateOne({ _id: signup.body.data.user.id }, { $set: { role: 'admin', permissions: ['users:read'] } });
    const res = await agent.get(`${API}/admin/users`).query('search[$ne]=x&status[$ne]=active');
    // Express parses 'search[$ne]' as a plain key, so it is ignored rather than injected.
    expect(res.status).toBe(200);
    expect(res.body.data.users.length).toBeGreaterThan(0);
  });

  it('login failures are indistinguishable for unknown and known accounts', async () => {
    const agent = request.agent(app).set(h);
    await agent.post(`${API}/auth/signup`).send({ name: 'K', email: 'known@example.com', password: 'Sup3rSecret1' });
    const wrongPw = await request(app).post(`${API}/auth/login`).set(h).send({ email: 'known@example.com', password: 'Wr0ngPassword1' });
    const noUser = await request(app).post(`${API}/auth/login`).set(h).send({ email: 'ghost@example.com', password: 'Wr0ngPassword1' });
    expect(wrongPw.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(wrongPw.body.message).toBe(noUser.body.message);
  });

  it('auth cookies are HttpOnly and the refresh cookie is path-scoped', async () => {
    const res = await request(app).post(`${API}/auth/signup`).set(h).send({ name: 'C', email: 'cookie@example.com', password: 'Sup3rSecret1' });
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies.length).toBe(2);
    for (const c of cookies) expect(c).toMatch(/HttpOnly/i);
    expect(cookies.find((c) => c.startsWith('refresh_token'))).toMatch(/Path=\/api\/v1\/auth/);
    expect(JSON.stringify(res.body)).not.toMatch(/token/i);
  });

  it('the webhook rejects unsigned and wrongly signed requests', async () => {
    const body = JSON.stringify({ event: 'payment.captured' });
    expect((await request(app).post(`${API}/payments/razorpay/webhook`).set('Content-Type', 'application/json').send(body)).status).toBeGreaterThanOrEqual(400);
    const bad = await request(app).post(`${API}/payments/razorpay/webhook`).set('Content-Type', 'application/json').set('x-razorpay-signature', 'deadbeef').send(body);
    expect(bad.status).toBeGreaterThanOrEqual(400);
  });
});

describe('environment safety rules', () => {
  const base = {
    MONGODB_URI: 'mongodb://127.0.0.1/x',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
  };
  it('rejects identical access and refresh secrets, naming the variable but not the value', async () => {
    const { loadEnv } = await import('../src/config/env.js');
    expect(() => loadEnv({ ...base, JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET })).toThrow(/JWT_REFRESH_SECRET: must differ/);
    try {
      loadEnv({ ...base, JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET });
    } catch (e) {
      expect(String(e)).not.toContain(base.JWT_ACCESS_SECRET);
    }
  });
  it('requires secure cookies and an https frontend in production', async () => {
    const { loadEnv } = await import('../src/config/env.js');
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'true' })).toThrow(/FRONTEND_URL/);
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'true', FRONTEND_URL: 'https://app.example.com' })).not.toThrow();
  });
  it('still allows plain-http defaults in development', async () => {
    const { loadEnv } = await import('../src/config/env.js');
    expect(() => loadEnv({ ...base })).not.toThrow();
  });
});

describe('refresh rate limit', () => {
  it('does not count requests that carry no refresh cookie', async () => {
    const { refreshHasNoCookie } = await import('../src/middleware/rate-limit.js');
    const req = (cookies?: Record<string, string>) => ({ cookies }) as unknown as import('express').Request;
    expect(refreshHasNoCookie(req(undefined))).toBe(true);
    expect(refreshHasNoCookie(req({}))).toBe(true);
    expect(refreshHasNoCookie(req({ access_token: 'x' }))).toBe(true);
    expect(refreshHasNoCookie(req({ refresh_token: 'abc.def' }))).toBe(false);
  });
});

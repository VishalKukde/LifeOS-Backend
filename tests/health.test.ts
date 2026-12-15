import { describe, it, expect, beforeAll } from 'vitest';
import type { Server } from 'node:http';

process.env.MONGODB_URI = 'mongodb://localhost:27017/test';
process.env.NODE_ENV = 'test';

let server: Server;
let base = '';

beforeAll(async () => {
  const { createApp } = await import('../src/app.js');
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, () => resolve());
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api/v1`;
  return () => server.close();
});

describe('health', () => {
  it('liveness returns ok in the standard envelope', async () => {
    const body = await (await fetch(`${base}/health`)).json();
    expect(body).toEqual({ success: true, message: 'Request completed', data: { status: 'ok' } });
  });

  it('readiness is 503 when MongoDB is not connected', async () => {
    const res = await fetch(`${base}/ready`);
    expect(res.status).toBe(503);
  });

  it('unknown routes return the standard error envelope', async () => {
    const res = await fetch(`${base}/nope`);
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('NOT_FOUND');
  });
});


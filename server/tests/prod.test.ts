import http from 'node:http';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { signToken } from '../src/auth';
import type { Pool } from '../src/db';
import { WsHub } from '../src/wsHub';

function mockPool(shouldFail = false): Pool {
  return {
    query: async (sql: string) => {
      if (shouldFail) throw new Error('DB down');
      if (sql === 'SELECT 1') return [[{ 1: 1 }], []];
      return [[], []];
    },
  } as unknown as Pool;
}

const servers: http.Server[] = [];
const hubs: WsHub[] = [];

afterEach(async () => {
  await Promise.all(hubs.map((hub) => hub.close()));
  hubs.length = 0;
  for (const server of servers) server.close();
  servers.length = 0;
});

describe('production hardening', () => {
  it('returns 200 on /api/ready when DB responds and 503 when DB fails', async () => {
    const okApp = createApp({ pool: mockPool(false), jwtSecret: 'test-secret-123456', simulators: new Map() });
    const okRes = await request(okApp).get('/api/ready');
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({ status: 'ok' });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failApp = createApp({ pool: mockPool(true), jwtSecret: 'test-secret-123456', simulators: new Map() });
      const failRes = await request(failApp).get('/api/ready');
      expect(failRes.status).toBe(503);
      expect(failRes.body).toEqual({ status: 'unavailable' });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('sets CSP headers and restricts CORS when corsOrigins is configured', async () => {
    const app = createApp({
      pool: mockPool(),
      jwtSecret: 'test-secret-123456',
      simulators: new Map(),
      corsOrigins: ['https://allowed.example.com'],
    });

    const allowed = await request(app).get('/api/health').set('Origin', 'https://allowed.example.com');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://allowed.example.com');
    expect(allowed.headers['content-security-policy']).toContain("default-src 'self'");

    const denied = await request(app).get('/api/health').set('Origin', 'https://evil.example.com');
    expect(denied.status).toBe(200);
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rate limits excessive auth attempts when enabled', async () => {
    const app = createApp({
      pool: mockPool(),
      jwtSecret: 'test-secret-123456',
      simulators: new Map(),
      enableRateLimit: true,
    });

    let lastStatus = 0;
    let retryAfter = '';
    for (let i = 0; i < 21; i++) {
      const res = await request(app).post('/api/auth/login').send({ email: 'bad', password: '' });
      lastStatus = res.status;
      retryAfter = String(res.headers['retry-after'] ?? '');
    }
    expect(lastStatus).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('rejects JWTs with non-positive-integer subject', async () => {
    const app = createApp({ pool: mockPool(), jwtSecret: 'test-secret-123456', simulators: new Map() });
    const badToken = signToken({ id: 0, email: 'a@b.com', name: 'Bad', role: 'fan' }, 'test-secret-123456');
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${badToken}`);
    expect(res.status).toBe(401);
  });

  it('enforces WebSocket allowedOrigins and maxConnections', async () => {
    const server = http.createServer();
    servers.push(server);
    const hub = new WsHub({
      server,
      pool: mockPool(),
      allowedOrigins: ['https://allowed.example.com'],
      maxConnections: 1,
    });
    hubs.push(hub);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Server did not start');

    const rejected = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    const rejectStatus = await new Promise<number>((resolve) => {
      rejected.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      rejected.once('error', () => resolve(0));
    });
    expect(rejectStatus).toBe(403);

    const first = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`, {
      headers: { Origin: 'https://allowed.example.com' },
    });
    await new Promise<void>((resolve, reject) => {
      first.once('open', resolve);
      first.once('error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hub.clientCount).toBe(1);

    const overLimit = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`, {
      headers: { Origin: 'https://allowed.example.com' },
    });
    const limitStatus = await new Promise<number>((resolve) => {
      overLimit.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      overLimit.once('error', () => resolve(0));
    });
    expect(limitStatus).toBe(503);

    first.close();
  });
});

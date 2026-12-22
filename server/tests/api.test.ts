import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createPool } from '../src/db';
import type { Pool } from '../src/db';
import { ensureSeed } from '../src/seed';
import { Simulator } from '../src/simulator';
import { seededRng } from './helpers';

/**
 * Contract tests against a real MySQL. They run only when TEST_DATABASE_URL is set,
 * e.g. TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3306/krikbuzz_test
 * The target schema is dropped and recreated, so never point this at real data.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('API contract', () => {
  let pool: Pool;
  let sim: Simulator;
  let app: ReturnType<typeof createApp>;
  const secret = 'test-secret';
  const unique = Date.now();
  const fan = { email: `fan-${unique}@example.com`, password: 'secret123', name: 'Test Fan' };

  beforeAll(async () => {
    const admin = await mysql.createConnection({ uri: url!, multipleStatements: true });
    await admin.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of ['chat_messages', 'predictions', 'balls', 'users', 'matches']) {
      await admin.query(`DROP TABLE IF EXISTS ${t}`);
    }
    await admin.query('SET FOREIGN_KEY_CHECKS = 1');
    await admin.query(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
    await admin.end();

    pool = createPool(url!);
    await ensureSeed(pool, {
      oversPerInnings: 2,
      admin: { email: 'admin@example.com', password: 'adminpass1', name: 'Admin' },
    });
    sim = new Simulator(pool, { matchId: 'demo', intervalMs: 1000, oversPerInnings: 2, rng: seededRng(5) });
    await sim.init();
    app = createApp({ pool, jwtSecret: secret, simulators: new Map([['demo', sim]]) });
  });

  afterAll(async () => {
    sim?.stop();
    await pool?.end();
  });

  it('GET /api/health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  describe('auth', () => {
    it('signs up and returns a token and user', async () => {
      const res = await request(app).post('/api/auth/signup').send(fan);
      expect(res.status).toBe(201);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user).toMatchObject({ email: fan.email, name: fan.name, role: 'fan' });
      expect(res.body.user.password_hash).toBeUndefined();
    });

    it('rejects a duplicate email with 409', async () => {
      const res = await request(app).post('/api/auth/signup').send(fan);
      expect(res.status).toBe(409);
    });

    it('rejects invalid input with 400', async () => {
      const res = await request(app).post('/api/auth/signup').send({ email: 'nope', password: '1', name: '' });
      expect(res.status).toBe(400);
    });

    it('never lets a client choose its own role', async () => {
      const res = await request(app)
        .post('/api/auth/signup')
        .send({ email: `sneaky-${unique}@example.com`, password: 'secret123', name: 'Sneaky', role: 'admin' });
      expect(res.status).toBe(201);
      expect(res.body.user.role).toBe('fan');
    });

    it('logs in with the right password and rejects the wrong one', async () => {
      const ok = await request(app).post('/api/auth/login').send({ email: fan.email, password: fan.password });
      expect(ok.status).toBe(200);
      expect(typeof ok.body.token).toBe('string');
      expect(ok.body.user.email).toBe(fan.email);

      const bad = await request(app).post('/api/auth/login').send({ email: fan.email, password: 'wrong-pass' });
      expect(bad.status).toBe(401);
      const unknown = await request(app).post('/api/auth/login').send({ email: 'ghost@example.com', password: 'whatever1' });
      expect(unknown.status).toBe(401);
    });

    it('GET /api/auth/me needs a valid bearer token', async () => {
      expect((await request(app).get('/api/auth/me')).status).toBe(401);
      expect((await request(app).get('/api/auth/me').set('Authorization', 'Bearer garbage')).status).toBe(401);
      const login = await request(app).post('/api/auth/login').send({ email: fan.email, password: fan.password });
      const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${login.body.token}`);
      expect(me.status).toBe(200);
      expect(me.body.user.email).toBe(fan.email);
    });
  });

  describe('matches and balls', () => {
    it('lists matches including demo', async () => {
      const res = await request(app).get('/api/matches');
      expect(res.status).toBe(200);
      expect(res.body.matches.map((m: { id: string }) => m.id)).toContain('demo');
    });

    it('returns 404 for an unknown match', async () => {
      expect((await request(app).get('/api/matches/nope/balls')).status).toBe(404);
    });

    it('rejects a bad since value', async () => {
      expect((await request(app).get('/api/matches/demo/balls?since=-1')).status).toBe(400);
      expect((await request(app).get('/api/matches/demo/balls?since=abc')).status).toBe(400);
    });

    it('returns only balls after seq, in increasing order, with no gaps', async () => {
      const adminLogin = await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: 'adminpass1' });
      const auth = { Authorization: `Bearer ${adminLogin.body.token}` };
      const sim1 = await request(app).post('/api/matches/demo/simulate').set(auth).send({ balls: 20 });
      expect(sim1.status).toBe(200);
      expect(sim1.body.balls).toHaveLength(20);

      const all = await request(app).get('/api/matches/demo/balls?since=0');
      expect(all.status).toBe(200);
      const seqs: number[] = all.body.balls.map((b: { seq: number }) => b.seq);
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
      expect(all.body.balls.every((b: { type: string }) => b.type === 'ball')).toBe(true);

      const since = seqs[9];
      const tail = await request(app).get(`/api/matches/demo/balls?since=${since}`);
      expect(tail.body.balls.map((b: { seq: number }) => b.seq)).toEqual(seqs.slice(10));

      const none = await request(app).get(`/api/matches/demo/balls?since=${seqs[seqs.length - 1]}`);
      expect(none.body.balls).toEqual([]);
    });

    it('scorecard matches the stored balls (legal balls only)', async () => {
      const [balls, card] = await Promise.all([
        request(app).get('/api/matches/demo/balls?since=0'),
        request(app).get('/api/matches/demo/scorecard'),
      ]);
      const inn1 = card.body.innings.find((i: { innings: number }) => i.innings === 1);
      const stored = balls.body.balls.filter((b: { innings: number }) => b.innings === 1);
      const runs = stored.reduce((s: number, b: { totalRuns: number }) => s + b.totalRuns, 0);
      const legal = stored.filter((b: { isLegal: boolean }) => b.isLegal).length;
      expect(inn1.runs).toBe(runs);
      expect(inn1.legalBalls).toBe(legal);
      expect(inn1.runRate).toBe(legal ? Math.round((runs / legal) * 6 * 100) / 100 : 0);
    });

    it('rolls into the next innings after the over limit and keeps seq increasing', async () => {
      const res = await request(app).get('/api/matches/demo/balls?since=0');
      const innings = new Set(res.body.balls.map((b: { innings: number }) => b.innings));
      expect(innings.size).toBeGreaterThan(1); // 2-over innings, 20+ balls bowled
    });
  });

  describe('POST /api/matches/:id/simulate (admin only)', () => {
    it('401 without a token', async () => {
      expect((await request(app).post('/api/matches/demo/simulate')).status).toBe(401);
    });
    it('403 for a fan', async () => {
      const login = await request(app).post('/api/auth/login').send({ email: fan.email, password: fan.password });
      const res = await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${login.body.token}`);
      expect(res.status).toBe(403);
    });
    it('200 for an admin', async () => {
      const login = await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: 'adminpass1' });
      expect(login.body.user.role).toBe('admin');
      const res = await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${login.body.token}`);
      expect(res.status).toBe(200);
      expect(res.body.balls).toHaveLength(1);
    });
  });

  describe('simulator restart', () => {
    it('resumes after the last stored seq with no gap and no duplicate', async () => {
      const before = await request(app).get('/api/matches/demo/balls?since=0');
      const lastSeq = before.body.balls[before.body.balls.length - 1].seq;

      const fresh = new Simulator(pool, { matchId: 'demo', intervalMs: 1000, oversPerInnings: 2, rng: seededRng(9) });
      await fresh.init();
      const next = await fresh.bowl();
      expect(next.seq).toBe(lastSeq + 1);
    });
  });
});

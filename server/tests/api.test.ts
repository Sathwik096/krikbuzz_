import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createPool } from '../src/db';
import type { Pool } from '../src/db';
import { ensureSeed } from '../src/seed';
import { Simulator } from '../src/simulator';
import { scoreCompletedOver } from '../src/predictions';
import { classifyQuestionLocally } from '../src/ai';
import { updateBallCommentary } from '../src/ballsRepo';
import { clearChatHistory } from '../src/chat';
import { createInningsSummary } from '../src/inningsSummaries';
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
  const broadcastEvents: object[] = [];
  const secret = 'test-secret';
  const unique = Date.now();
  const fan = { email: `fan-${unique}@example.com`, password: 'secret123', name: 'Test Fan' };

  beforeAll(async () => {
    const admin = await mysql.createConnection({ uri: url!, multipleStatements: true });
    await admin.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of ['chat_messages', 'innings_summaries', 'predictions', 'balls', 'users', 'matches']) {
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
    app = createApp({
      pool,
      jwtSecret: secret,
      simulators: new Map([['demo', sim]]),
      moderateChat: async () => null,
      classifyQuestion: async (question, players) => classifyQuestionLocally(question, players),
      broadcast: (_matchId, event) => broadcastEvents.push(event),
    });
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

      await updateBallCommentary(pool, 'demo', seqs[0], 'A factual commentary line.');
      const withCommentary = await request(app).get('/api/matches/demo/balls?since=0&limit=1');
      expect(withCommentary.body.balls[0].commentary).toBe('A factual commentary line.');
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

    it('answers supported questions from the current stored scorecard and refuses unrelated questions', async () => {
      const card = await request(app).get('/api/matches/demo/scorecard');
      const current = card.body.innings.at(-1);
      const topRuns = Math.max(...current.batters.map((batter: { runs: number }) => batter.runs));
      const topScorer = current.batters.find((batter: { runs: number }) => batter.runs === topRuns);

      const top = await request(app).post('/api/matches/demo/ask').send({ question: 'Who is the top scorer?' });
      expect(top.status).toBe(200);
      expect(top.body.answer).toContain(topScorer.name);
      expect(top.body.answer).toContain(`${topRuns} runs`);

      const unsupported = await request(app).post('/api/matches/demo/ask').send({ question: 'What is the weather?' });
      expect(unsupported.status).toBe(200);
      expect(unsupported.body.answer).toContain('I can only answer questions supported by the match scorecard');

      expect((await request(app).post('/api/matches/demo/ask').send({ question: '' })).status).toBe(400);
      expect((await request(app).post('/api/matches/nope/ask').send({ question: 'What is the score?' })).status).toBe(404);
    });

    it('stores and returns innings summaries', async () => {
      const card = await request(app).get('/api/matches/demo/scorecard');
      const innings = card.body.innings.at(-1);
      const summary = await createInningsSummary(pool, 'demo', innings.innings, async ({ teamName, scorecard }) => {
        expect(teamName).toBe(innings.innings % 2 === 1 ? 'Mumbai Mavericks' : 'Delhi Dynamos');
        expect(scorecard.runs).toBe(innings.runs);
        return ['Highlight one.', 'Highlight two.', 'Highlight three.'];
      });

      const response = await request(app).get('/api/matches/demo/summaries?limit=1');
      expect(response.status).toBe(200);
      expect(response.body.summaries[0]).toMatchObject({ ...summary, createdAt: expect.any(String) });
      expect((await request(app).get('/api/matches/nope/summaries')).status).toBe(404);
      expect((await request(app).get('/api/matches/demo/summaries?limit=21')).status).toBe(400);
    });
  });

  describe('POST /api/matches/:id/simulate (admin only)', () => {
    it('401 without a token', async () => {
      expect((await request(app).post('/api/matches/demo/simulate')).status).toBe(401);
    });
    describe('predictions and leaderboard', () => {
      it('locks predictions to the next unstarted over, scores once, and ranks fans', async () => {
        const login = await request(app).post('/api/auth/login').send({ email: fan.email, password: fan.password });
        const auth = { Authorization: `Bearer ${login.body.token}` };
        const status = await request(app).get('/api/matches/demo/predictions').set(auth);
        expect(status.status).toBe(200);
        const target = status.body.target as { innings: number; over: number };

        const created = await request(app)
          .post('/api/matches/demo/predictions')
          .set(auth)
          .send({ ...target, bucket: '6-10' });
        expect(created.status).toBe(201);
        expect(created.body.prediction).toMatchObject({ ...target, bucket: '6-10', points: null });

        const duplicate = await request(app)
          .post('/api/matches/demo/predictions')
          .set(auth)
          .send({ ...target, bucket: '0-5' });
        expect(duplicate.status).toBe(409);

        const secondFan = await request(app)
          .post('/api/auth/signup')
          .send({ email: `second-${unique}@example.com`, password: 'secret123', name: 'Second Fan' });
        const secondAuth = { Authorization: `Bearer ${secondFan.body.token}` };

        let targetStarted = false;
        for (let attempt = 0; attempt < 60; attempt++) {
          const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT COUNT(*) AS deliveries FROM balls
              WHERE match_id = ? AND innings_no = ? AND over_no = ?`,
            ['demo', target.innings, target.over],
          );
          if (Number(rows[0].deliveries) > 0) {
            targetStarted = true;
            break;
          }
          await sim.bowl();
        }
        expect(targetStarted).toBe(true);

        const locked = await request(app)
          .post('/api/matches/demo/predictions')
          .set(secondAuth)
          .send({ ...target, bucket: '0-5' });
        expect(locked.status).toBe(409);

        let completed = false;
        for (let attempt = 0; attempt < 60; attempt++) {
          const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT
               (SELECT COALESCE(SUM(is_legal), 0) FROM balls WHERE match_id = ? AND innings_no = ? AND over_no = ?) AS over_legal,
               COALESCE(SUM(is_legal), 0) AS innings_legal,
               COALESCE(SUM(is_wicket), 0) AS innings_wickets
             FROM balls WHERE match_id = ? AND innings_no = ?`,
            [ 'demo', target.innings, target.over, 'demo', target.innings ],
          );
          if (Number(rows[0].over_legal) >= 6 || Number(rows[0].innings_legal) >= 12 || Number(rows[0].innings_wickets) >= 10) {
            completed = true;
            break;
          }
          await sim.bowl();
        }
        expect(completed).toBe(true);

        const scoring = await scoreCompletedOver(pool, 'demo', target.innings, target.over, 2);
        expect(scoring.scored).toBe(true);
        const [fanRows] = await pool.query<RowDataPacket[]>('SELECT id FROM users WHERE email = ?', [fan.email]);
        const [predictionRows] = await pool.query<RowDataPacket[]>(
          `SELECT points FROM predictions
            WHERE match_id = ? AND user_id = ? AND innings_no = ? AND over_no = ?`,
          ['demo', Number(fanRows[0].id), target.innings, target.over],
        );
        expect(predictionRows).toHaveLength(1);
        expect([0, 3, 10]).toContain(Number(predictionRows[0].points));
        const leaderboard = await request(app).get('/api/matches/demo/leaderboard');
        expect(leaderboard.status).toBe(200);
        expect(leaderboard.body.leaderboard[0]).toMatchObject({ name: fan.name });
        expect(leaderboard.body.leaderboard[0].points).toBeGreaterThanOrEqual(0);
      });
    });

    describe('fan chat', () => {
      it('persists chat, blocks abusive text, and enforces 5 per 10 seconds', async () => {
        const registration = await request(app)
          .post('/api/auth/signup')
          .send({ email: `chat-${unique}@example.com`, password: 'secret123', name: 'Chat Fan' });
        const auth = { Authorization: `Bearer ${registration.body.token}` };

        const blocked = await request(app).post('/api/matches/demo/chat').set(auth).send({ text: 'This is f.u.c.k.' });
        expect(blocked.status).toBe(422);

        for (let index = 0; index < 4; index++) {
          const sent = await request(app).post('/api/matches/demo/chat').set(auth).send({ text: `Great shot ${index}` });
          expect(sent.status).toBe(201);
          expect(sent.body.message).toMatchObject({ userName: 'Chat Fan', text: `Great shot ${index}` });
        }
        expect(broadcastEvents.at(-1)).toMatchObject({ type: 'chat', userName: 'Chat Fan', text: 'Great shot 3' });

        const limited = await request(app).post('/api/matches/demo/chat').set(auth).send({ text: 'One more message' });
        expect(limited.status).toBe(429);
        expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

        const history = await request(app).get('/api/matches/demo/chat?limit=10');
        expect(history.status).toBe(200);
        expect(history.body.messages.some((message: { userName: string }) => message.userName === 'Chat Fan')).toBe(true);

        expect(await clearChatHistory(pool)).toBeGreaterThan(0);
        const clearedHistory = await request(app).get('/api/matches/demo/chat?limit=10');
        expect(clearedHistory.body.messages).toEqual([]);
      });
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

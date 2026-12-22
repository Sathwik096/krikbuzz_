import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { Pool } from './db';
import { requireAuth, requireRole } from './auth';
import { HttpError, asyncHandler, parseBody } from './http';
import { getBallsFromInnings, getBallsSince, getLastBall } from './ballsRepo';
import { computeScorecard } from './scorecard';
import { toWire } from './types';
import type { Simulator } from './simulator';

interface MatchRow {
  id: string;
  name: string;
  teamA: string;
  teamB: string;
  status: string;
  oversPerInnings: number;
}

async function findMatch(pool: Pool, id: string): Promise<MatchRow> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, name, team_a, team_b, status, overs_per_innings FROM matches WHERE id = ?',
    [id],
  );
  const r = rows[0];
  if (!r) throw new HttpError(404, 'Match not found');
  return { id: r.id, name: r.name, teamA: r.team_a, teamB: r.team_b, status: r.status, oversPerInnings: r.overs_per_innings };
}

/** Scorecard for the latest `count` innings (the demo match never ends, so we never scan all of it). */
async function recentScorecard(pool: Pool, matchId: string, count: number) {
  const last = await getLastBall(pool, matchId);
  if (!last) return { lastSeq: 0, innings: [] };
  const balls = await getBallsFromInnings(pool, matchId, Math.max(1, last.innings - (count - 1)));
  return { lastSeq: last.seq, innings: computeScorecard(balls) };
}

const sinceSchema = z.coerce.number().int().min(0);
const limitSchema = z.coerce.number().int().min(1).max(100000);
const simulateSchema = z.object({ balls: z.number().int().min(1).max(60).optional() });

export function matchesRouter(pool: Pool, secret: string, simulators: Map<string, Simulator>): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT m.id, m.name, m.team_a, m.team_b, m.status, m.overs_per_innings,
                COALESCE((SELECT MAX(seq) FROM balls b WHERE b.match_id = m.id), 0) AS last_seq
           FROM matches m ORDER BY m.created_at ASC`,
      );
      res.json({
        matches: rows.map((r) => ({
          id: r.id,
          name: r.name,
          teamA: r.team_a,
          teamB: r.team_b,
          status: r.status,
          oversPerInnings: r.overs_per_innings,
          lastSeq: Number(r.last_seq),
        })),
      });
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const match = await findMatch(pool, String(req.params.id));
      const { lastSeq, innings } = await recentScorecard(pool, match.id, 2);
      res.json({ ...match, lastSeq, current: innings.length ? innings[innings.length - 1] : null });
    }),
  );

  router.get(
    '/:id/scorecard',
    asyncHandler(async (req, res) => {
      const match = await findMatch(pool, String(req.params.id));
      const { lastSeq, innings } = await recentScorecard(pool, match.id, 2);
      res.json({ matchId: match.id, lastSeq, innings });
    }),
  );

  // Every ball after `since`, in order. This is the replay endpoint used for catch-up.
  router.get(
    '/:id/balls',
    asyncHandler(async (req, res) => {
      const match = await findMatch(pool, String(req.params.id));
      const since = sinceSchema.safeParse(req.query.since ?? 0);
      if (!since.success) throw new HttpError(400, 'since must be a non-negative integer');
      let limit: number | undefined;
      if (req.query.limit !== undefined) {
        const parsed = limitSchema.safeParse(req.query.limit);
        if (!parsed.success) throw new HttpError(400, 'limit must be an integer between 1 and 100000');
        limit = parsed.data;
      }
      const balls = await getBallsSince(pool, match.id, since.data, limit);
      res.json({ balls: balls.map(toWire) });
    }),
  );

  // Admin only: bowl extra balls on demand (default 1, max 60) on a simulated match.
  router.post(
    '/:id/simulate',
    requireAuth(secret),
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const match = await findMatch(pool, String(req.params.id));
      const sim = simulators.get(match.id);
      if (!sim) throw new HttpError(400, 'This match has no simulator');
      const { balls: count = 1 } = parseBody(simulateSchema, req.body);
      const bowled = [];
      for (let i = 0; i < count; i++) bowled.push(await sim.bowl());
      res.json({ balls: bowled.map(toWire) });
    }),
  );

  return router;
}

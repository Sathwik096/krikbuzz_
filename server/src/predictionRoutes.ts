import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { Pool } from './db';
import { requireAuth } from './auth';
import { HttpError, asyncHandler, parseBody } from './http';
import { createPrediction, getLeaderboard, getPredictionStatus } from './predictions';

const predictionSchema = z.object({
  innings: z.number().int().min(1),
  over: z.number().int().min(1),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

export type EngagementBroadcaster = (matchId: string, event: object) => void;

async function getMatch(pool: Pool, matchId: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, overs_per_innings FROM matches WHERE id = ?',
    [matchId],
  );
  if (!rows.length) throw new HttpError(404, 'Match not found');
  return { id: String(rows[0].id), oversPerInnings: Number(rows[0].overs_per_innings) };
}

export function predictionRouter(
  pool: Pool,
  secret: string,
  broadcast?: EngagementBroadcaster,
): Router {
  const router = Router();

  router.get(
    '/:id/predictions',
    requireAuth(secret),
    asyncHandler(async (req, res) => {
      const match = await getMatch(pool, String(req.params.id));
      const data = await getPredictionStatus(pool, match.id, req.user!.id, match.oversPerInnings);
      res.json(data);
    }),
  );

  router.post(
    '/:id/predictions',
    requireAuth(secret),
    asyncHandler(async (req, res) => {
      const match = await getMatch(pool, String(req.params.id));
      const body = parseBody(predictionSchema, req.body);
      const prediction = await createPrediction(pool, {
        matchId: match.id,
        userId: req.user!.id,
        ...body,
        oversPerInnings: match.oversPerInnings,
      });
      res.status(201).json({ prediction });
    }),
  );

  router.get(
    '/:id/leaderboard',
    asyncHandler(async (req, res) => {
      const match = await getMatch(pool, String(req.params.id));
      const leaderboard = await getLeaderboard(pool, match.id);
      res.json({ leaderboard });
    }),
  );

  return router;
}

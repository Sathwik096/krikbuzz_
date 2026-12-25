import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { isDuplicateKey } from './db';
import { HttpError } from './http';
import { bucketFor, scorePrediction } from './scorecard';
import type { Bucket } from './scorecard';
import { withMatchLock } from './ballsRepo';

export interface PredictionTarget {
  innings: number;
  over: number;
}

export interface LeaderboardEntry {
  userId: number;
  name: string;
  points: number;
  predictions: number;
}

async function nextTarget(conn: PoolConnection, matchId: string, oversPerInnings: number): Promise<PredictionTarget> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT innings_no, MAX(over_no) AS last_over,
            COALESCE(SUM(is_legal), 0) AS legal_balls,
            COALESCE(SUM(is_wicket), 0) AS wickets
       FROM balls
      WHERE match_id = ?
        AND innings_no = (SELECT MAX(innings_no) FROM balls WHERE match_id = ?)
      GROUP BY innings_no`,
    [matchId, matchId],
  );
  if (!rows.length) return { innings: 1, over: 1 };

  const innings = Number(rows[0].innings_no);
  const legalBalls = Number(rows[0].legal_balls);
  const wickets = Number(rows[0].wickets);
  if (legalBalls >= oversPerInnings * 6 || wickets >= 10) return { innings: innings + 1, over: 1 };
  const over = Number(rows[0].last_over) + 1;
  return over > oversPerInnings ? { innings: innings + 1, over: 1 } : { innings, over };
}

export async function getPredictionStatus(pool: Pool, matchId: string, userId: number, oversPerInnings: number) {
  const conn = await pool.getConnection();
  try {
    const target = await nextTarget(conn, matchId, oversPerInnings);
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT innings_no AS innings, over_no AS \`over\`, bucket, points
         FROM predictions
        WHERE match_id = ? AND user_id = ? AND innings_no = ? AND over_no = ?`,
      [matchId, userId, target.innings, target.over],
    );
    return { target, prediction: rows[0] ?? null };
  } finally {
    conn.release();
  }
}

export async function createPrediction(
  pool: Pool,
  input: { matchId: string; userId: number; innings: number; over: number; bucket: Bucket; oversPerInnings: number },
) {
  try {
    return await withMatchLock(pool, input.matchId, async (conn) => {
      const target = await nextTarget(conn, input.matchId, input.oversPerInnings);
      if (input.innings !== target.innings || input.over !== target.over) {
        throw new HttpError(409, 'Predictions are only accepted for the next unstarted over');
      }
      await conn.query(
        `INSERT INTO predictions (match_id, user_id, innings_no, over_no, bucket)
         VALUES (?, ?, ?, ?, ?)`,
        [input.matchId, input.userId, input.innings, input.over, input.bucket],
      );
      return { innings: input.innings, over: input.over, bucket: input.bucket, points: null };
    });
  } catch (err) {
    if (isDuplicateKey(err)) throw new HttpError(409, 'You already predicted this over');
    throw err;
  }
}

async function leaderboardQuery(conn: PoolConnection, matchId: string): Promise<LeaderboardEntry[]> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT u.id AS user_id, u.name, SUM(p.points) AS points, COUNT(*) AS predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
      WHERE p.match_id = ? AND p.points IS NOT NULL
      GROUP BY u.id, u.name, u.created_at
      ORDER BY points DESC, u.created_at ASC, u.id ASC
      LIMIT 100`,
    [matchId],
  );
  return rows.map((row) => ({
    userId: Number(row.user_id),
    name: row.name,
    points: Number(row.points),
    predictions: Number(row.predictions),
  }));
}

export async function getLeaderboard(pool: Pool, matchId: string): Promise<LeaderboardEntry[]> {
  const conn = await pool.getConnection();
  try {
    return await leaderboardQuery(conn, matchId);
  } finally {
    conn.release();
  }
}

/** Scores predictions once the over or its innings has ended. */
export async function scoreCompletedOver(
  pool: Pool,
  matchId: string,
  innings: number,
  over: number,
  oversPerInnings: number,
): Promise<{ scored: boolean; leaderboard: LeaderboardEntry[] }> {
  return withMatchLock(pool, matchId, async (conn) => {
    const [overRows] = await conn.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS deliveries, COALESCE(SUM(is_legal), 0) AS legal_balls,
              COALESCE(SUM(runs_bat + extras), 0) AS runs
         FROM balls WHERE match_id = ? AND innings_no = ? AND over_no = ?`,
      [matchId, innings, over],
    );
    const [inningsRows] = await conn.query<RowDataPacket[]>(
      `SELECT COALESCE(SUM(is_legal), 0) AS legal_balls,
              COALESCE(SUM(is_wicket), 0) AS wickets
         FROM balls WHERE match_id = ? AND innings_no = ?`,
      [matchId, innings],
    );
    const overStats = overRows[0];
    const inningsStats = inningsRows[0];
    const overEnded =
      Number(overStats.legal_balls) >= 6 ||
      Number(inningsStats.legal_balls) >= oversPerInnings * 6 ||
      Number(inningsStats.wickets) >= 10;
    if (!overEnded || Number(overStats.deliveries) === 0) {
      return { scored: false, leaderboard: [] };
    }

    const [pending] = await conn.query<RowDataPacket[]>(
      `SELECT id, bucket FROM predictions
        WHERE match_id = ? AND innings_no = ? AND over_no = ? AND points IS NULL`,
      [matchId, innings, over],
    );
    for (const prediction of pending) {
      const points = scorePrediction(prediction.bucket as Bucket, Number(overStats.runs));
      await conn.query(
        `UPDATE predictions SET points = ?, scored_at = CURRENT_TIMESTAMP(3)
          WHERE id = ? AND points IS NULL`,
        [points, prediction.id],
      );
    }

    return { scored: pending.length > 0, leaderboard: await leaderboardQuery(conn, matchId) };
  });
}

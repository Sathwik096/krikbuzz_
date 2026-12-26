import type { Pool } from './db';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Ball, ExtraType } from './types';

const COLS =
  'match_id, seq, innings_no, over_no, ball_in_over, batter, non_striker, bowler, runs_bat, extras, ' +
  'extra_type, is_legal, is_wicket, wicket_kind, player_out, commentary, created_at';

function rowToBall(r: RowDataPacket): Ball {
  return {
    matchId: r.match_id,
    seq: Number(r.seq),
    innings: Number(r.innings_no),
    over: Number(r.over_no),
    ballInOver: Number(r.ball_in_over),
    batter: r.batter,
    nonStriker: r.non_striker,
    bowler: r.bowler,
    runsBat: Number(r.runs_bat),
    extras: Number(r.extras),
    extraType: (r.extra_type as ExtraType | null) ?? null,
    isLegal: Boolean(r.is_legal),
    wicket: r.is_wicket ? { kind: r.wicket_kind, playerOut: r.player_out } : null,
    commentary: r.commentary ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export async function insertBall(pool: Pool, b: Ball): Promise<void> {
  await withMatchLock(pool, b.matchId, async (conn) => {
    await conn.query(
      `INSERT INTO balls (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        b.matchId,
        b.seq,
        b.innings,
        b.over,
        b.ballInOver,
        b.batter,
        b.nonStriker,
        b.bowler,
        b.runsBat,
        b.extras,
        b.extraType,
        b.isLegal ? 1 : 0,
        b.wicket ? 1 : 0,
        b.wicket?.kind ?? null,
        b.wicket?.playerOut ?? null,
        b.commentary,
        new Date(b.createdAt),
      ],
    );
  });
}

/** Serialize operations that must not race with the first ball of an over. */
export async function withMatchLock<T>(
  pool: Pool,
  matchId: string,
  work: (conn: PoolConnection) => Promise<T>,
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [matches] = await conn.query<RowDataPacket[]>('SELECT id FROM matches WHERE id = ? FOR UPDATE', [matchId]);
    if (!matches.length) throw new Error(`Cannot lock unknown match "${matchId}"`);
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/** Every ball with seq > since, in order. `limit` is optional; omit it to get all of them. */
export async function getBallsSince(pool: Pool, matchId: string, since: number, limit?: number): Promise<Ball[]> {
  const sql = `SELECT ${COLS} FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC` + (limit ? ' LIMIT ?' : '');
  const params: Array<string | number> = limit ? [matchId, since, limit] : [matchId, since];
  const [rows] = await pool.query<RowDataPacket[]>(sql, params);
  return rows.map(rowToBall);
}

export async function getInningsBalls(pool: Pool, matchId: string, innings: number): Promise<Ball[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${COLS} FROM balls WHERE match_id = ? AND innings_no = ? ORDER BY seq ASC`,
    [matchId, innings],
  );
  return rows.map(rowToBall);
}

/** Balls of innings >= fromInnings (used to build the scorecard without scanning an endless demo match). */
export async function getBallsFromInnings(pool: Pool, matchId: string, fromInnings: number): Promise<Ball[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${COLS} FROM balls WHERE match_id = ? AND innings_no >= ? ORDER BY seq ASC`,
    [matchId, fromInnings],
  );
  return rows.map(rowToBall);
}

export async function getLastBall(pool: Pool, matchId: string): Promise<Ball | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${COLS} FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1`,
    [matchId],
  );
  return rows.length ? rowToBall(rows[0]) : null;
}

export async function updateBallCommentary(pool: Pool, matchId: string, seq: number, commentary: string): Promise<void> {
  const [result] = await pool.query(
    'UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?',
    [commentary, matchId, seq],
  );
  if (!('affectedRows' in result) || result.affectedRows !== 1) {
    throw new Error(`Could not save commentary for match "${matchId}" ball ${seq}`);
  }
}

import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { Pool } from './db';
import { generateInningsHighlights } from './ai';
import type { InningsHighlightsInput } from './ai';
import { HttpError, asyncHandler } from './http';
import { getInningsBalls } from './ballsRepo';
import { computeInnings } from './scorecard';

export interface InningsSummary {
  matchId: string;
  innings: number;
  teamName: string;
  runs: number;
  wickets: number;
  overs: string;
  highlights: string[];
  createdAt: string;
}

type InningsHighlightsGenerator = (input: InningsHighlightsInput) => Promise<string[]>;

const limitSchema = z.coerce.number().int().min(1).max(20);

function parseHighlights(value: unknown): string[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
    throw new Error('Stored innings summary has invalid highlights');
  }
  return parsed;
}

function rowToSummary(row: RowDataPacket): InningsSummary {
  return {
    matchId: String(row.match_id),
    innings: Number(row.innings_no),
    teamName: String(row.team_name),
    runs: Number(row.runs),
    wickets: Number(row.wickets),
    overs: String(row.overs),
    highlights: parseHighlights(row.highlights),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function saveInningsSummary(pool: Pool, summary: InningsSummary): Promise<void> {
  await pool.query(
    `INSERT INTO innings_summaries
       (match_id, innings_no, team_name, runs, wickets, overs, highlights)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       team_name = VALUES(team_name),
       runs = VALUES(runs),
       wickets = VALUES(wickets),
       overs = VALUES(overs),
       highlights = VALUES(highlights),
       created_at = CURRENT_TIMESTAMP(3)`,
    [
      summary.matchId,
      summary.innings,
      summary.teamName,
      summary.runs,
      summary.wickets,
      summary.overs,
      JSON.stringify(summary.highlights),
    ],
  );
}

export async function getInningsSummaries(pool: Pool, matchId: string, limit = 5): Promise<InningsSummary[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT match_id, innings_no, team_name, runs, wickets, overs, highlights, created_at
       FROM innings_summaries
      WHERE match_id = ?
      ORDER BY innings_no DESC
      LIMIT ?`,
    [matchId, limit],
  );
  return rows.map(rowToSummary);
}

export async function createInningsSummary(
  pool: Pool,
  matchId: string,
  inningsNumber: number,
  generate: InningsHighlightsGenerator = generateInningsHighlights,
): Promise<InningsSummary> {
  const [matches] = await pool.query<RowDataPacket[]>(
    'SELECT team_a, team_b FROM matches WHERE id = ?',
    [matchId],
  );
  if (!matches.length) throw new Error(`Cannot summarize unknown match "${matchId}"`);

  const balls = await getInningsBalls(pool, matchId, inningsNumber);
  if (!balls.length) throw new Error(`Cannot summarize empty innings ${inningsNumber} for "${matchId}"`);
  const scorecard = computeInnings(inningsNumber, balls);
  const teamName = inningsNumber % 2 === 1 ? String(matches[0].team_a) : String(matches[0].team_b);
  const highlights = await generate({ teamName, scorecard });
  const summary: InningsSummary = {
    matchId,
    innings: inningsNumber,
    teamName,
    runs: scorecard.runs,
    wickets: scorecard.wickets,
    overs: scorecard.overs,
    highlights,
    createdAt: new Date().toISOString(),
  };
  await saveInningsSummary(pool, summary);
  return summary;
}

export function inningsSummaryRouter(pool: Pool): Router {
  const router = Router();

  router.get(
    '/:id/summaries',
    asyncHandler(async (req, res) => {
      const matchId = String(req.params.id);
      const [matches] = await pool.query<RowDataPacket[]>('SELECT id FROM matches WHERE id = ?', [matchId]);
      if (!matches.length) throw new HttpError(404, 'Match not found');
      const parsedLimit = limitSchema.safeParse(req.query.limit ?? 5);
      if (!parsedLimit.success) throw new HttpError(400, 'limit must be an integer between 1 and 20');
      res.json({ summaries: await getInningsSummaries(pool, matchId, parsedLimit.data) });
    }),
  );

  return router;
}

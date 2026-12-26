import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { Pool } from './db';
import { HttpError, asyncHandler, parseBody } from './http';
import { classifyQuestion } from './ai';
import type { QuestionClassifier } from './ai';
import { getInningsBalls, getLastBall } from './ballsRepo';
import { computeInnings } from './scorecard';

const askSchema = z.object({ question: z.string().trim().min(1).max(300) });

export function askRouter(pool: Pool, classify: QuestionClassifier = classifyQuestion): Router {
  const router = Router();

  router.post(
    '/:id/ask',
    asyncHandler(async (req, res) => {
      const question = parseBody(askSchema, req.body).question;
      const matchId = String(req.params.id);
      const [matchRows] = await pool.query<RowDataPacket[]>('SELECT id FROM matches WHERE id = ?', [matchId]);
      if (!matchRows.length) throw new HttpError(404, 'Match not found');

      const lastBall = await getLastBall(pool, matchId);
      if (!lastBall) {
        res.json({ answer: 'No deliveries have been recorded for this match yet.' });
        return;
      }

      const balls = await getInningsBalls(pool, matchId, lastBall.innings);
      const innings = computeInnings(lastBall.innings, balls);
      const players = innings.batters.map((batter) => batter.name);
      const intent = await classify(question, players);
      let answer: string;

      switch (intent.intent) {
        case 'current_score':
          answer = `The current score is ${innings.runs}/${innings.wickets} in innings ${innings.innings} (${innings.overs} overs).`;
          break;
        case 'top_scorer': {
          const topRuns = Math.max(...innings.batters.map((batter) => batter.runs));
          const leaders = innings.batters.filter((batter) => batter.runs === topRuns).map((batter) => batter.name);
          answer = `${leaders.join(' and ')} ${leaders.length === 1 ? 'is' : 'are'} the top scorer${leaders.length === 1 ? '' : 's'} with ${topRuns} runs in the current innings.`;
          break;
        }
        case 'player_runs': {
          const batter = innings.batters.find((entry) => entry.name === intent.player);
          answer = batter
            ? `${batter.name} has scored ${batter.runs} runs in the current innings.`
            : `There is no batting data for ${intent.player} in the current innings.`;
          break;
        }
        case 'current_batters': {
          const active = innings.batters.filter((batter) => !batter.out);
          if (innings.wickets >= 10 || active.length === 0) {
            answer = `All wickets have fallen in innings ${innings.innings}; the innings is complete.`;
          } else if (active.length === 1) {
            const b = active[0];
            answer = `${b.name} (${b.runs} off ${b.balls}) is currently at the crease; the next batter has not faced a ball yet.`;
          } else {
            const pair = active.slice(-2).map((b) => `${b.name} (${b.runs} off ${b.balls})`);
            answer = `${pair.join(' and ')} are currently batting in innings ${innings.innings}.`;
          }
          break;
        }
        case 'current_bowler': {
          const bowler = innings.bowlers.find((entry) => entry.name === lastBall.bowler);
          answer = bowler
            ? `${bowler.name} is currently bowling (${bowler.overs} overs, ${bowler.runs} runs, ${bowler.wickets} wicket${bowler.wickets === 1 ? '' : 's'}).`
            : `${lastBall.bowler} is currently bowling.`;
          break;
        }
        case 'top_bowler': {
          const topWickets = innings.bowlers.length ? Math.max(...innings.bowlers.map((bowler) => bowler.wickets)) : 0;
          if (topWickets <= 0) {
            answer = 'No wickets have been credited to a bowler yet in the current innings.';
          } else {
            const leaders = innings.bowlers.filter((bowler) => bowler.wickets === topWickets).map((bowler) => bowler.name);
            answer = `${leaders.join(' and ')} ${leaders.length === 1 ? 'is' : 'are'} the leading wicket-taker${leaders.length === 1 ? '' : 's'} with ${topWickets} wicket${topWickets === 1 ? '' : 's'} in the current innings.`;
          }
          break;
        }
        case 'wickets':
          answer = `${innings.wickets} wicket${innings.wickets === 1 ? '' : 's'} ha${innings.wickets === 1 ? 's' : 've'} fallen in the current innings.`;
          break;
        case 'run_rate':
          answer = `The current run rate is ${innings.runRate.toFixed(2)} runs per over.`;
          break;
        case 'overs':
          answer = `${innings.overs} overs have been completed in the current innings.`;
          break;
        case 'unsupported':
          answer = 'I can only answer questions supported by the match scorecard, such as the current score, run rate, wickets, overs, top scorer, current batters, current bowler, or top bowler.';
          break;
      }

      res.json({ answer });
    }),
  );

  return router;
}

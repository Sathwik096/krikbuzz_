import type { Ball } from './types';
import type { InningsScore } from './scorecard';

const DEFAULT_MODEL = 'gemini-helium';
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

export type QuestionIntent =
  | { intent: 'current_score' }
  | { intent: 'top_scorer' }
  | { intent: 'player_runs'; player: string }
  | { intent: 'current_batters' }
  | { intent: 'current_bowler' }
  | { intent: 'top_bowler' }
  | { intent: 'wickets' }
  | { intent: 'run_rate' }
  | { intent: 'overs' }
  | { intent: 'unsupported' };

export type QuestionClassifier = (question: string, players: string[]) => Promise<QuestionIntent>;

export interface InningsHighlightsInput {
  teamName: string;
  scorecard: InningsScore;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

async function complete(prompt: string, timeoutMs: number): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured');

  const response = await fetch(GEMINI_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL ?? DEFAULT_MODEL,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Gemini returned HTTP ${response.status}`);
  const data = await response.json() as ChatCompletionResponse;
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Gemini returned an empty response');
  return content;
}

function ballFacts(ball: Ball): string {
  const outcome = ball.wicket
    ? `${ball.wicket.playerOut} was dismissed (${ball.wicket.kind})`
    : ball.runsBat === 0
      ? 'no runs were scored from the bat'
      : `${ball.runsBat} runs were scored from the bat`;
  const extras = ball.extras > 0 ? ` and ${ball.extras} ${ball.extraType ?? 'extra'} runs` : '';
  return `${ball.batter} faced ${ball.bowler}; ${outcome}${extras}.`;
}

export function fallbackCommentary(ball: Ball): string {
  if (ball.wicket) return `${ball.bowler} dismisses ${ball.wicket.playerOut} (${ball.wicket.kind}).`;
  if (ball.extraType === 'wide') return `Wide from ${ball.bowler}; ${ball.extras} extra run${ball.extras === 1 ? '' : 's'}.`;
  if (ball.extraType === 'noball') return `No-ball from ${ball.bowler}; ${ball.runsBat} off the bat.`;
  if (ball.runsBat === 4) return `FOUR! ${ball.batter} finds the boundary off ${ball.bowler}.`;
  if (ball.runsBat === 6) return `SIX! ${ball.batter} clears the boundary off ${ball.bowler}.`;
  if (ball.runsBat === 0 && ball.extras === 0) return `No run from ${ball.batter} against ${ball.bowler}.`;
  return `${ball.batter} takes ${ball.runsBat + ball.extras} run${ball.runsBat + ball.extras === 1 ? '' : 's'} off ${ball.bowler}.`;
}

export async function generateBallCommentary(ball: Ball): Promise<string> {
  if (!process.env.GEMINI_API_KEY) return fallbackCommentary(ball);

  try {
    const content = await complete(
      `Write one concise, neutral cricket commentary line using only these delivery facts. Do not add score, context, events, or names not present in the facts. Return JSON only: {"commentary":"..."}. Facts: ${ballFacts(ball)}`,
      2500,
    );
    const parsed = JSON.parse(content) as { commentary?: unknown };
    if (typeof parsed.commentary !== 'string') throw new Error('Gemini returned invalid commentary');
    const commentary = parsed.commentary.replace(/[\r\n]+/g, ' ').trim().slice(0, 240);
    if (!commentary) throw new Error('Gemini returned empty commentary');
    return commentary;
  } catch (err) {
    console.warn('[ai] Commentary generation failed; using factual fallback:', err);
    return fallbackCommentary(ball);
  }
}

export function fallbackInningsHighlights({ teamName, scorecard }: InningsHighlightsInput): string[] {
  const topScorer = [...scorecard.batters].sort((a, b) => b.runs - a.runs || b.balls - a.balls)[0];
  const bestBowler = [...scorecard.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const boundaries = scorecard.batters.reduce(
    (totals, batter) => ({ fours: totals.fours + batter.fours, sixes: totals.sixes + batter.sixes }),
    { fours: 0, sixes: 0 },
  );

  return [
    `${teamName} finished on ${scorecard.runs}/${scorecard.wickets} in ${scorecard.overs} overs.`,
    topScorer
      ? `${topScorer.name} top-scored with ${topScorer.runs} runs from ${topScorer.balls} balls.`
      : 'No batter recorded a score in this innings.',
    bestBowler
      ? `${bestBowler.name} took ${bestBowler.wickets} wicket${bestBowler.wickets === 1 ? '' : 's'} for ${bestBowler.runs} runs.`
      : `The innings included ${boundaries.fours} fours and ${boundaries.sixes} sixes.`,
  ];
}

export async function generateInningsHighlights(input: InningsHighlightsInput): Promise<string[]> {
  const fallback = fallbackInningsHighlights(input);
  if (!process.env.GEMINI_API_KEY) return fallback;

  try {
    const content = await complete(
      `Write exactly three concise factual cricket-innings highlights from the scorecard facts below. Do not add any statistic, player, result, or event not present in the facts. Return JSON only as {"highlights":["...","...","..."]}. Facts: ${JSON.stringify(input)}`,
      4000,
    );
    const parsed = JSON.parse(content) as { highlights?: unknown };
    if (
      !Array.isArray(parsed.highlights)
      || parsed.highlights.length !== 3
      || !parsed.highlights.every((item): item is string =>
        typeof item === 'string' && Boolean(item.trim()) && item.length <= 240)
    ) throw new Error('Gemini returned invalid innings highlights');
    return parsed.highlights.map((item) => item.trim());
  } catch (err) {
    console.warn('[ai] Innings summary generation failed; using scorecard facts:', err);
    return fallback;
  }
}

function normalizeQuestion(question: string): string {
  return question.toLocaleLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function classifyQuestionLocally(question: string, players: string[]): QuestionIntent {
  const normalized = normalizeQuestion(question);
  const player = players.find((name) => normalized.includes(normalizeQuestion(name)));

  if (player && /\bruns?\b/.test(normalized)) return { intent: 'player_runs', player };
  if (/\b(top|highest|leading)\s+scor(er|ing)\b|\bmost runs\b/.test(normalized)) return { intent: 'top_scorer' };
  if (/\b(top|best|leading)\s+bowler\b|\b(most|highest|leading)\s+wickets?\b|\bwicket\s*taker\b/.test(normalized)) {
    return { intent: 'top_bowler' };
  }
  if (/\bwho\b.*\b(batting|bat|at the crease|on strike|not out)\b|\bcurrent\s+batters?\b|\bbatters?\s+at\s+the\s+crease\b/.test(normalized)) {
    return { intent: 'current_batters' };
  }
  if (/\bwho\b.*\b(bowling|bowl|bowled)\b|\bcurrent\s+bowler\b/.test(normalized)) {
    return { intent: 'current_bowler' };
  }
  if (/\brun rate\b|\brr\b/.test(normalized)) return { intent: 'run_rate' };
  if (/\bwickets?\b/.test(normalized)) return { intent: 'wickets' };
  if (/\bovers?\b/.test(normalized)) return { intent: 'overs' };
  if (/\bscore\b|\btotal runs\b/.test(normalized)) return { intent: 'current_score' };
  return { intent: 'unsupported' };
}

export const classifyQuestion: QuestionClassifier = async (question, players) => {
  const fallback = classifyQuestionLocally(question, players);
  if (!process.env.GEMINI_API_KEY) return fallback;

  try {
    const content = await complete(
      `Classify the user's cricket-match question. Return JSON only with intent and, only for player_runs, player. Valid intents: current_score, top_scorer, player_runs, current_batters, current_bowler, top_bowler, wickets, run_rate, overs, unsupported. For player_runs use exactly one player name from the supplied list. If unsupported or ambiguous, choose unsupported. Do not answer the question. Players: ${JSON.stringify(players)}. Question: ${JSON.stringify(question)}`,
      2500,
    );
    const parsed = JSON.parse(content) as { intent?: unknown; player?: unknown };
    const intent = parsed.intent;
    const requestedPlayer = parsed.player;
    if (intent === 'player_runs' && typeof requestedPlayer === 'string') {
      const knownPlayer = players.find((name) => name.toLocaleLowerCase() === requestedPlayer.toLocaleLowerCase());
      return knownPlayer ? { intent, player: knownPlayer } : fallback;
    }
    if (
      intent === 'current_score' || intent === 'top_scorer' ||
      intent === 'current_batters' || intent === 'current_bowler' || intent === 'top_bowler' ||
      intent === 'wickets' || intent === 'run_rate' || intent === 'overs' || intent === 'unsupported'
    ) return { intent };
    throw new Error('Gemini returned an invalid question intent');
  } catch (err) {
    console.warn('[ai] Question classification failed; using local matching:', err);
    return fallback;
  }
};

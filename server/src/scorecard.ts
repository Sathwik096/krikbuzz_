import type { Ball } from './types';

/**
 * Pure scorecard maths. Everything is derived from the ball list, so there are
 * no stored counters that can drift away from the truth.
 *
 * Rules:
 *  - Only legal deliveries count towards overs (wides and no-balls do not).
 *  - Overs are shown as completedOvers.ballsInCurrentOver, e.g. 4.3.
 *  - Run rate = runs / legalBalls * 6.
 */

export type Bucket = '0-5' | '6-10' | '11+';
export const BUCKETS: readonly Bucket[] = ['0-5', '6-10', '11+'];

export const ballRuns = (b: Ball): number => b.runsBat + b.extras;

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function oversString(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return round2((runs / legalBalls) * 6);
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  howOut: string | null;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface InningsScore {
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: { wides: number; noBalls: number; byes: number; legByes: number; total: number };
  batters: BatterLine[];
  bowlers: BowlerLine[];
}

/** Compute one innings from its balls (any order is fine, they are sorted by seq). */
export function computeInnings(innings: number, allBalls: Ball[]): InningsScore {
  const balls = [...allBalls].sort((a, b) => a.seq - b.seq);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  const extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 };
  const batters = new Map<string, BatterLine>();
  const bowlers = new Map<string, BowlerLine>();

  const batter = (name: string): BatterLine => {
    let line = batters.get(name);
    if (!line) {
      line = { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, howOut: null };
      batters.set(name, line);
    }
    return line;
  };
  const bowler = (name: string): BowlerLine => {
    let line = bowlers.get(name);
    if (!line) {
      line = { name, legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0 };
      bowlers.set(name, line);
    }
    return line;
  };

  for (const b of balls) {
    const total = ballRuns(b);
    runs += total;
    if (b.isLegal) legalBalls += 1;

    const bat = batter(b.batter);
    batter(b.nonStriker); // register in order of appearance
    const bowl = bowler(b.bowler);

    // Batter: bat runs always; ball faced unless it is a wide.
    bat.runs += b.runsBat;
    if (b.extraType !== 'wide') bat.balls += 1;
    if (b.runsBat === 4) bat.fours += 1;
    if (b.runsBat === 6) bat.sixes += 1;

    // Extras buckets.
    if (b.extraType === 'wide') extras.wides += b.extras;
    else if (b.extraType === 'noball') extras.noBalls += b.extras;
    else if (b.extraType === 'bye') extras.byes += b.extras;
    else if (b.extraType === 'legbye') extras.legByes += b.extras;
    extras.total += b.extras;

    // Bowler: byes and leg byes are not charged to the bowler.
    const charged = b.runsBat + (b.extraType === 'wide' || b.extraType === 'noball' ? b.extras : 0);
    bowl.runs += charged;
    if (b.isLegal) bowl.legalBalls += 1;

    if (b.wicket) {
      wickets += 1;
      const out = batter(b.wicket.playerOut);
      out.out = true;
      const bowlerCredited = b.wicket.kind !== 'run out';
      out.howOut = bowlerCredited ? `${b.wicket.kind} b ${b.bowler}` : 'run out';
      if (bowlerCredited) bowl.wickets += 1;
    }
  }

  for (const line of batters.values()) {
    line.strikeRate = line.balls > 0 ? round2((line.runs / line.balls) * 100) : 0;
  }
  for (const line of bowlers.values()) {
    line.overs = oversString(line.legalBalls);
    line.economy = runRate(line.runs, line.legalBalls);
  }

  return {
    innings,
    runs,
    wickets,
    legalBalls,
    overs: oversString(legalBalls),
    runRate: runRate(runs, legalBalls),
    extras,
    batters: [...batters.values()],
    bowlers: [...bowlers.values()],
  };
}

/** Group balls by innings and compute each. Innings are returned in ascending order. */
export function computeScorecard(balls: Ball[]): InningsScore[] {
  const groups = new Map<number, Ball[]>();
  for (const b of balls) {
    const list = groups.get(b.innings);
    if (list) list.push(b);
    else groups.set(b.innings, [b]);
  }
  return [...groups.keys()].sort((a, b) => a - b).map((n) => computeInnings(n, groups.get(n)!));
}

// ---- Over helpers (used by predictions) ----

/** Total runs (bat + extras) scored in one over, including wides and no-balls bowled in it. */
export function overRuns(balls: Ball[], innings: number, over: number): number {
  let total = 0;
  for (const b of balls) if (b.innings === innings && b.over === over) total += ballRuns(b);
  return total;
}

/** An over is complete once its sixth legal ball has been bowled. */
export function isOverComplete(balls: Ball[], innings: number, over: number): boolean {
  return balls.some((b) => b.innings === innings && b.over === over && b.isLegal && b.ballInOver === 6);
}

export function bucketFor(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 points for the right bucket, 3 for an adjacent one, otherwise 0. */
export function scorePrediction(predicted: Bucket, actualRuns: number): number {
  const diff = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(actualRuns)));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

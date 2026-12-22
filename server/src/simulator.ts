import { EventEmitter } from 'node:events';
import type { Pool } from './db';
import { isDuplicateKey } from './db';
import { getInningsBalls, getLastBall, insertBall } from './ballsRepo';
import type { Ball, ExtraType } from './types';

/**
 * Ball simulator for the always-live demo match.
 *
 * - Innings numbers and seq only ever increase, so the match "loops forever"
 *   (innings 1, 2, 3, 4, ...) without ever resetting or deleting data.
 * - Odd innings: team A bats. Even innings: team B bats.
 * - State is rebuilt from the database on start, so a restart resumes exactly
 *   where it left off with no seq gaps.
 * - The pure functions below (newInnings, applyBall, generateDelivery...) are
 *   unit tested without a database.
 *
 * Events: 'ball' (Ball) after the row is committed, 'inningsEnd' ({matchId, innings}).
 */

export const TEAMS = [
  {
    name: 'Mumbai Mavericks',
    players: [
      'Arjun Rao', 'Rohan Mehta', 'Vikram Singh', 'Karan Desai', 'Sameer Khan', 'Dev Patel',
      'Nikhil Joshi', 'Aman Verma', 'Ishaan Nair', 'Tarun Bhat', 'Kabir Sethi',
    ],
  },
  {
    name: 'Delhi Dynamos',
    players: [
      'Aditya Kulkarni', 'Rahul Chauhan', 'Siddharth Iyer', 'Manav Gupta', 'Yash Thakur', 'Pranav Menon',
      'Harsh Vyas', 'Varun Kapoor', 'Omkar Pawar', 'Neeraj Sharma', 'Zaid Ansari',
    ],
  },
] as const;

export type Rng = () => number;

export interface InningsState {
  innings: number;
  over: number; // 1-based, the over currently being bowled
  legalInOver: number; // legal balls bowled in the current over (0..5 between deliveries)
  legalBalls: number;
  wickets: number;
  striker: number; // index into the batting side's players
  nonStriker: number;
  nextBatter: number;
}

export type Delivery = Omit<Ball, 'matchId' | 'seq' | 'commentary' | 'createdAt'>;
type Outcome = Pick<Ball, 'runsBat' | 'extras' | 'extraType' | 'isLegal' | 'wicket'>;

export const battingTeamIndex = (innings: number): number => (innings - 1) % 2;

export function newInnings(innings: number): InningsState {
  return { innings, over: 1, legalInOver: 0, legalBalls: 0, wickets: 0, striker: 0, nonStriker: 1, nextBatter: 2 };
}

export function isInningsOver(s: InningsState, oversPerInnings: number): boolean {
  return s.legalBalls >= oversPerInnings * 6 || s.wickets >= 10;
}

/** Advance the innings state by one delivery. Pure. */
export function applyBall(s: InningsState, b: Outcome): InningsState {
  const players = TEAMS[battingTeamIndex(s.innings)].players;
  const next: InningsState = { ...s };

  // Runs physically run by the batters decide the strike change.
  const runsRun = b.extraType === 'bye' || b.extraType === 'legbye' ? b.extras : b.extraType === 'wide' ? 0 : b.runsBat;
  const swap = runsRun % 2 === 1;

  if (b.isLegal) {
    next.legalBalls += 1;
    next.legalInOver += 1;
  }

  if (b.wicket) {
    next.wickets += 1;
    const incoming = Math.min(next.nextBatter, players.length - 1);
    if (b.wicket.playerOut === players[s.nonStriker]) next.nonStriker = incoming;
    else next.striker = incoming;
    next.nextBatter += 1;
  }

  if (swap) [next.striker, next.nonStriker] = [next.nonStriker, next.striker];

  if (b.isLegal && next.legalInOver === 6) {
    // End of over: strike changes and the next over begins.
    [next.striker, next.nonStriker] = [next.nonStriker, next.striker];
    next.over += 1;
    next.legalInOver = 0;
  }
  return next;
}

/** Rebuild the state of an innings by replaying its stored balls. */
export function replay(innings: number, balls: Array<Pick<Ball, 'runsBat' | 'extras' | 'extraType' | 'isLegal' | 'wicket'>>): InningsState {
  return balls.reduce((st, b) => applyBall(st, b), newInnings(innings));
}

function pickWeighted<T>(rng: Rng, items: ReadonlyArray<readonly [T, number]>): T {
  const total = items.reduce((sum, [, w]) => sum + w, 0);
  let r = rng() * total;
  for (const [item, w] of items) {
    r -= w;
    if (r < 0) return item;
  }
  return items[items.length - 1][0];
}

/** Produce the next delivery for the current state. Pure given the rng. */
export function generateDelivery(s: InningsState, rng: Rng): Delivery {
  const batSide = TEAMS[battingTeamIndex(s.innings)].players;
  const bowlSide = TEAMS[1 - battingTeamIndex(s.innings)].players;
  const bowlers = bowlSide.slice(6); // the five specialist bowlers
  const bowler = bowlers[(s.over - 1) % bowlers.length];
  const batter = batSide[s.striker];
  const nonStriker = batSide[s.nonStriker];

  const base = { innings: s.innings, over: s.over, batter, nonStriker, bowler };
  const roll = rng();

  if (roll < 0.04) {
    return { ...base, ballInOver: s.legalInOver, runsBat: 0, extras: 1, extraType: 'wide', isLegal: false, wicket: null };
  }
  if (roll < 0.06) {
    const runsBat = pickWeighted(rng, [[0, 5], [1, 3], [4, 2], [6, 1]] as const);
    return { ...base, ballInOver: s.legalInOver, runsBat, extras: 1, extraType: 'noball', isLegal: false, wicket: null };
  }
  if (roll < 0.075) {
    const extraType: ExtraType = rng() < 0.5 ? 'bye' : 'legbye';
    const extras = pickWeighted(rng, [[1, 3], [2, 1]] as const);
    return { ...base, ballInOver: s.legalInOver + 1, runsBat: 0, extras, extraType, isLegal: true, wicket: null };
  }

  const outcome = pickWeighted<number | 'W'>(rng, [[0, 34], [1, 30], [2, 8], [3, 1], [4, 12], [6, 6], ['W', 6]]);
  if (outcome === 'W') {
    const kind = pickWeighted(rng, [['bowled', 30], ['caught', 40], ['lbw', 15], ['run out', 10], ['stumped', 5]] as const);
    const playerOut = kind === 'run out' && rng() < 0.5 ? nonStriker : batter;
    return {
      ...base,
      ballInOver: s.legalInOver + 1,
      runsBat: 0,
      extras: 0,
      extraType: null,
      isLegal: true,
      wicket: { kind, playerOut },
    };
  }
  return { ...base, ballInOver: s.legalInOver + 1, runsBat: outcome, extras: 0, extraType: null, isLegal: true, wicket: null };
}

export interface SimOptions {
  matchId: string;
  intervalMs: number;
  oversPerInnings: number;
  rng?: Rng;
}

export class Simulator extends EventEmitter {
  private state: InningsState | null = null;
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly rng: Rng;

  constructor(
    private readonly pool: Pool,
    private readonly opts: SimOptions,
  ) {
    super();
    this.rng = opts.rng ?? Math.random;
  }

  get matchId(): string {
    return this.opts.matchId;
  }

  /** Rebuild state from the database so a restart resumes without gaps. */
  async init(): Promise<void> {
    const last = await getLastBall(this.pool, this.opts.matchId);
    if (!last) {
      this.seq = 0;
      this.state = newInnings(1);
      return;
    }
    const balls = await getInningsBalls(this.pool, this.opts.matchId, last.innings);
    let st = replay(last.innings, balls);
    if (isInningsOver(st, this.opts.oversPerInnings)) st = newInnings(last.innings + 1);
    this.seq = last.seq;
    this.state = st;
  }

  /** Bowl one delivery now. Calls are serialised, so the timer and admin calls never race on seq. */
  bowl(): Promise<Ball> {
    const run = this.chain.then(() => this.bowlOnce());
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async bowlOnce(): Promise<Ball> {
    if (!this.state) await this.init();

    for (let attempt = 0; attempt < 2; attempt++) {
      const st = this.state!;
      const ball: Ball = {
        ...generateDelivery(st, this.rng),
        matchId: this.opts.matchId,
        seq: this.seq + 1,
        commentary: null,
        createdAt: new Date().toISOString(),
      };
      try {
        await insertBall(this.pool, ball);
      } catch (err) {
        if (isDuplicateKey(err) && attempt === 0) {
          // Another writer used this seq; reload from the database and retry once.
          await this.init();
          continue;
        }
        throw err;
      }

      this.seq = ball.seq;
      const after = applyBall(st, ball);
      const ended = isInningsOver(after, this.opts.oversPerInnings);
      this.state = ended ? newInnings(after.innings + 1) : after;

      this.safeEmit('ball', ball);
      if (ended) this.safeEmit('inningsEnd', { matchId: this.opts.matchId, innings: after.innings });
      return ball;
    }
    throw new Error('Could not allocate a sequence number');
  }

  /** A misbehaving listener must never stop the live feed. */
  private safeEmit(event: string, payload: unknown): void {
    try {
      this.emit(event, payload);
    } catch (err) {
      console.error(`[sim] listener for "${event}" threw:`, err);
    }
  }

  /** Start the endless loop: one ball every intervalMs, no overlap, errors never kill it. */
  start(): void {
    if (this.running) return;
    this.running = true;
    const tick = async () => {
      if (!this.running) return;
      const started = Date.now();
      let delay: number;
      try {
        await this.bowl();
        delay = Math.max(0, this.opts.intervalMs - (Date.now() - started));
      } catch (err) {
        console.error('[sim] failed to bowl, retrying in 1s:', err);
        delay = 1000;
      }
      if (this.running) this.timer = setTimeout(tick, delay);
    };
    void tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

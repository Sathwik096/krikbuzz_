import type { Ball } from '../src/types';

let seqCounter = 0;

/** Build a Ball for tests. Defaults to a legal dot ball in innings 1, over 1. */
export function ball(over: Partial<Ball> = {}): Ball {
  seqCounter += 1;
  return {
    matchId: 'demo',
    seq: seqCounter,
    innings: 1,
    over: 1,
    ballInOver: 1,
    batter: 'A Batter',
    nonStriker: 'B Batter',
    bowler: 'X Bowler',
    runsBat: 0,
    extras: 0,
    extraType: null,
    isLegal: true,
    wicket: null,
    commentary: null,
    createdAt: new Date(0).toISOString(),
    ...over,
  };
}

/** Deterministic RNG (mulberry32) so simulator tests are reproducible. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

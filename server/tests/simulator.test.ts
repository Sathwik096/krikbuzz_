import { describe, expect, it } from 'vitest';
import { TEAMS, applyBall, battingTeamIndex, generateDelivery, isInningsOver, newInnings, replay } from '../src/simulator';
import type { InningsState } from '../src/simulator';
import { computeInnings } from '../src/scorecard';
import type { Ball } from '../src/types';
import { seededRng } from './helpers';

const OVERS = 10;

function playInnings(innings: number, seed: number): { balls: Ball[]; state: InningsState } {
  const rng = seededRng(seed);
  let state = newInnings(innings);
  const balls: Ball[] = [];
  let seq = 0;
  while (!isInningsOver(state, OVERS)) {
    const d = generateDelivery(state, rng);
    const b: Ball = { ...d, matchId: 'demo', seq: ++seq, commentary: null, createdAt: new Date(0).toISOString() };
    balls.push(b);
    state = applyBall(state, b);
    if (balls.length > 1000) throw new Error('innings did not end');
  }
  return { balls, state };
}

describe('simulator (pure logic)', () => {
  it.each([1, 2, 3, 42, 99])('plays a valid full innings (seed %i)', (seed) => {
    const { balls, state } = playInnings(1, seed);

    // Ends on the over limit or on 10 wickets, never beyond.
    expect(state.legalBalls <= OVERS * 6).toBe(true);
    expect(state.legalBalls === OVERS * 6 || state.wickets === 10).toBe(true);

    for (const b of balls) {
      expect(b.ballInOver).toBeGreaterThanOrEqual(0);
      expect(b.ballInOver).toBeLessThanOrEqual(6);
      if (!b.isLegal) expect(b.wicket).toBeNull(); // wickets only fall on legal balls
      if (!b.isLegal) expect(b.extras).toBeGreaterThanOrEqual(1);
      expect(b.batter).not.toBe(b.nonStriker);
    }
  });

  it('keeps the scorecard consistent with the state', () => {
    const { balls, state } = playInnings(1, 7);
    const score = computeInnings(1, balls);
    expect(score.legalBalls).toBe(state.legalBalls);
    expect(score.wickets).toBe(state.wickets);
  });

  it('uses the correct batting side and a bowler from the other side', () => {
    const { balls } = playInnings(2, 5);
    const batting = TEAMS[battingTeamIndex(2)].players as readonly string[];
    const bowling = TEAMS[1 - battingTeamIndex(2)].players as readonly string[];
    for (const b of balls) {
      expect(batting).toContain(b.batter);
      expect(bowling).toContain(b.bowler);
    }
    expect(battingTeamIndex(1)).toBe(0);
    expect(battingTeamIndex(3)).toBe(0);
  });

  it('never has the same bowler in consecutive overs', () => {
    const { balls } = playInnings(1, 11);
    const bowlerByOver = new Map<number, string>();
    for (const b of balls) bowlerByOver.set(b.over, b.bowler);
    const overs = [...bowlerByOver.keys()].sort((a, b) => a - b);
    for (let i = 1; i < overs.length; i++) {
      expect(bowlerByOver.get(overs[i])).not.toBe(bowlerByOver.get(overs[i - 1]));
    }
  });

  it('replays a stored innings to the exact same state (restart resume)', () => {
    const { balls, state } = playInnings(1, 21);
    // Resume from partway through: replay must match stepping live.
    const half = balls.slice(0, 40);
    let live = newInnings(1);
    for (const b of half) live = applyBall(live, b);
    expect(replay(1, half)).toEqual(live);
    expect(replay(1, balls)).toEqual(state);
  });

  it('rotates strike on odd runs and at the end of an over', () => {
    let s = newInnings(1);
    const base = { extraType: null, extras: 0, isLegal: true, wicket: null } as const;
    s = applyBall(s, { ...base, runsBat: 1 });
    expect([s.striker, s.nonStriker]).toEqual([1, 0]);
    s = applyBall(s, { ...base, runsBat: 2 });
    expect([s.striker, s.nonStriker]).toEqual([1, 0]);
    for (let i = 0; i < 4; i++) s = applyBall(s, { ...base, runsBat: 0 });
    // six legal balls bowled: over ended, strike swapped
    expect(s.over).toBe(2);
    expect(s.legalInOver).toBe(0);
    expect([s.striker, s.nonStriker]).toEqual([0, 1]);
  });

  it('brings in the next batter on a wicket', () => {
    const s = applyBall(newInnings(1), {
      runsBat: 0,
      extras: 0,
      extraType: null,
      isLegal: true,
      wicket: { kind: 'bowled', playerOut: TEAMS[0].players[0] },
    });
    expect(s.wickets).toBe(1);
    expect(s.striker).toBe(2);
    expect(s.nonStriker).toBe(1);
    expect(s.nextBatter).toBe(3);
  });
});

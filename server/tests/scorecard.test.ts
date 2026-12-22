import { describe, expect, it } from 'vitest';
import {
  bucketFor,
  computeInnings,
  computeScorecard,
  isOverComplete,
  overRuns,
  oversString,
  runRate,
  scorePrediction,
} from '../src/scorecard';
import { ball } from './helpers';

describe('oversString', () => {
  it('formats legal balls as overs.balls', () => {
    expect(oversString(0)).toBe('0.0');
    expect(oversString(5)).toBe('0.5');
    expect(oversString(6)).toBe('1.0');
    expect(oversString(27)).toBe('4.3');
  });
});

describe('runRate', () => {
  it('is runs per over using legal balls only', () => {
    expect(runRate(30, 12)).toBe(15);
    expect(runRate(7, 4)).toBe(10.5);
    expect(runRate(1, 3)).toBe(2);
  });
  it('is 0 before any legal ball', () => {
    expect(runRate(1, 0)).toBe(0); // a wide on the first delivery
  });
});

describe('computeInnings', () => {
  it('counts runs, wickets and legal balls', () => {
    const s = computeInnings(1, [
      ball({ runsBat: 4, ballInOver: 1 }),
      ball({ runsBat: 1, ballInOver: 2 }),
      ball({ runsBat: 0, ballInOver: 3, wicket: { kind: 'bowled', playerOut: 'B Batter' } }),
    ]);
    expect(s.runs).toBe(5);
    expect(s.wickets).toBe(1);
    expect(s.legalBalls).toBe(3);
    expect(s.overs).toBe('0.3');
    expect(s.runRate).toBe(10);
  });

  it('wides and no-balls add runs but are not legal balls', () => {
    const s = computeInnings(1, [
      ball({ extras: 1, extraType: 'wide', isLegal: false, ballInOver: 0 }),
      ball({ extras: 1, runsBat: 4, extraType: 'noball', isLegal: false, ballInOver: 0 }),
      ball({ runsBat: 2, ballInOver: 1 }),
    ]);
    expect(s.runs).toBe(1 + 5 + 2);
    expect(s.legalBalls).toBe(1);
    expect(s.overs).toBe('0.1');
    expect(s.extras).toMatchObject({ wides: 1, noBalls: 1, total: 2 });
  });

  it('keeps an over at 6 legal balls even with extras in it', () => {
    const balls = [
      ball({ extras: 1, extraType: 'wide', isLegal: false, ballInOver: 0 }),
      ...[1, 2, 3, 4, 5, 6].map((n) => ball({ ballInOver: n, runsBat: 1 })),
    ];
    const s = computeInnings(1, balls);
    expect(s.legalBalls).toBe(6);
    expect(s.overs).toBe('1.0');
    expect(s.runs).toBe(7);
    expect(s.runRate).toBe(7);
  });

  it('counts byes and leg byes as extras but not against the bowler or batter', () => {
    const s = computeInnings(1, [ball({ extras: 2, extraType: 'bye' }), ball({ extras: 1, extraType: 'legbye' })]);
    expect(s.runs).toBe(3);
    expect(s.extras).toMatchObject({ byes: 2, legByes: 1, total: 3 });
    expect(s.bowlers[0]).toMatchObject({ runs: 0, legalBalls: 2 });
    expect(s.batters.find((b) => b.name === 'A Batter')).toMatchObject({ runs: 0, balls: 2 });
  });

  it('does not charge a wide as a ball faced but does charge the bowler', () => {
    const s = computeInnings(1, [ball({ extras: 1, extraType: 'wide', isLegal: false, ballInOver: 0 })]);
    expect(s.batters.find((b) => b.name === 'A Batter')?.balls).toBe(0);
    expect(s.bowlers[0]).toMatchObject({ runs: 1, legalBalls: 0 });
  });

  it('credits the bowler with wickets except run outs', () => {
    const s = computeInnings(1, [
      ball({ wicket: { kind: 'caught', playerOut: 'A Batter' } }),
      ball({ batter: 'C Batter', wicket: { kind: 'run out', playerOut: 'C Batter' } }),
    ]);
    expect(s.wickets).toBe(2);
    expect(s.bowlers[0].wickets).toBe(1);
    expect(s.batters.find((b) => b.name === 'A Batter')).toMatchObject({ out: true, howOut: 'caught b X Bowler' });
    expect(s.batters.find((b) => b.name === 'C Batter')).toMatchObject({ out: true, howOut: 'run out' });
  });

  it('tracks fours, sixes and strike rate', () => {
    const s = computeInnings(1, [ball({ runsBat: 4 }), ball({ runsBat: 6 }), ball({ runsBat: 0 }), ball({ runsBat: 2 })]);
    const a = s.batters.find((b) => b.name === 'A Batter')!;
    expect(a).toMatchObject({ runs: 12, balls: 4, fours: 1, sixes: 1, strikeRate: 300 });
  });

  it('is independent of input order', () => {
    const a = ball({ runsBat: 1 });
    const b = ball({ runsBat: 4 });
    expect(computeInnings(1, [b, a])).toEqual(computeInnings(1, [a, b]));
  });

  it('handles an empty innings', () => {
    const s = computeInnings(1, []);
    expect(s).toMatchObject({ runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 });
  });
});

describe('computeScorecard', () => {
  it('splits balls into innings in order', () => {
    const sc = computeScorecard([
      ball({ innings: 2, runsBat: 6 }),
      ball({ innings: 1, runsBat: 1 }),
      ball({ innings: 1, runsBat: 1 }),
    ]);
    expect(sc.map((i) => [i.innings, i.runs])).toEqual([
      [1, 2],
      [2, 6],
    ]);
  });
});

describe('over helpers', () => {
  const balls = [
    ball({ innings: 1, over: 1, ballInOver: 1, runsBat: 4 }),
    ball({ innings: 1, over: 1, ballInOver: 0, extras: 1, extraType: 'wide', isLegal: false }),
    ball({ innings: 1, over: 2, ballInOver: 1, runsBat: 6 }),
  ];
  it('sums bat runs and extras for one over of one innings', () => {
    expect(overRuns(balls, 1, 1)).toBe(5);
    expect(overRuns(balls, 1, 2)).toBe(6);
    expect(overRuns(balls, 2, 1)).toBe(0);
  });
  it('knows an over is complete only after its 6th legal ball', () => {
    expect(isOverComplete(balls, 1, 1)).toBe(false);
    expect(isOverComplete([...balls, ball({ innings: 1, over: 1, ballInOver: 6 })], 1, 1)).toBe(true);
  });
});

describe('predictions scoring', () => {
  it('buckets runs at the boundaries', () => {
    expect(bucketFor(0)).toBe('0-5');
    expect(bucketFor(5)).toBe('0-5');
    expect(bucketFor(6)).toBe('6-10');
    expect(bucketFor(10)).toBe('6-10');
    expect(bucketFor(11)).toBe('11+');
    expect(bucketFor(36)).toBe('11+');
  });
  it('gives 10 for the right bucket, 3 for the next one, else 0', () => {
    expect(scorePrediction('6-10', 8)).toBe(10);
    expect(scorePrediction('0-5', 8)).toBe(3);
    expect(scorePrediction('11+', 8)).toBe(3);
    expect(scorePrediction('0-5', 12)).toBe(0);
    expect(scorePrediction('11+', 2)).toBe(0);
  });
});

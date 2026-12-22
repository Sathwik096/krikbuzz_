export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';

export interface Wicket {
  kind: string;
  playerOut: string;
}

/** One delivery, as stored. `over` is 1-based; `ballInOver` = legal balls completed in the over after this delivery. */
export interface Ball {
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extras: number;
  extraType: ExtraType | null;
  isLegal: boolean;
  wicket: Wicket | null;
  commentary: string | null;
  createdAt: string;
}

/** JSON shape sent over REST (`/balls`) and the WebSocket (`type: "ball"`). */
export interface BallMessage {
  type: 'ball';
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  ball: number;
  batter: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  extras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  isLegal: boolean;
  wicket: Wicket | null;
  commentary: string | null;
  ts: string;
}

export function toWire(b: Ball): BallMessage {
  return {
    type: 'ball',
    matchId: b.matchId,
    seq: b.seq,
    innings: b.innings,
    over: b.over,
    ball: b.ballInOver,
    batter: b.batter,
    nonStriker: b.nonStriker,
    bowler: b.bowler,
    runs: b.runsBat,
    extras: b.extras,
    extraType: b.extraType,
    totalRuns: b.runsBat + b.extras,
    isLegal: b.isLegal,
    wicket: b.wicket,
    commentary: b.commentary,
    ts: b.createdAt,
  };
}

import http from 'node:http';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type { Pool } from '../src/db';
import type { Ball } from '../src/types';
import { WsHub } from '../src/wsHub';

function fakeRow(seq: number): Record<string, unknown> {
  return {
    match_id: 'demo',
    seq,
    innings_no: 1,
    over_no: 1,
    ball_in_over: seq,
    batter: 'A Batter',
    non_striker: 'B Batter',
    bowler: 'X Bowler',
    runs_bat: 0,
    extras: 0,
    extra_type: null,
    is_legal: 1,
    is_wicket: 0,
    wicket_kind: null,
    player_out: null,
    commentary: null,
    created_at: new Date(0),
  };
}

function fakePool(replay: number[] = [], latest = 0): Pool {
  return {
    query: async (sql: string) => {
      if (sql.includes('ORDER BY seq DESC LIMIT 1')) {
        return latest ? [[fakeRow(latest)], []] : [[], []];
      }
      if (sql.includes('seq >')) {
        return [replay.map(fakeRow), []];
      }
      return [[], []];
    },
  } as unknown as Pool;
}

function ball(seq: number): Ball {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 1,
    ballInOver: seq,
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
  };
}

const servers: http.Server[] = [];
const hubs: WsHub[] = [];

afterEach(() => {
  for (const hub of hubs) hub.close();
  hubs.length = 0;
  for (const server of servers) server.close();
  servers.length = 0;
});

describe('WsHub', () => {
  it('replays missed balls and then sends live balls', async () => {
    const server = http.createServer();
    servers.push(server);
    const hub = new WsHub({ server, pool: fakePool([2, 3], 3) });
    hubs.push(hub);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Server did not start');

    const client = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=1`);
    const messages: Array<{ seq: number; type: string }> = [];
    client.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    await new Promise<void>((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    hub.publish(ball(4));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(messages.map((message) => message.seq)).toEqual([2, 3, 4]);
    expect(messages.every((message) => message.type === 'ball')).toBe(true);

    const chatReceived = new Promise<{ type: string; text: string }>((resolve) => {
      client.on('message', (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.type === 'chat') resolve(message);
      });
    });
    hub.publishEvent('demo', { type: 'chat', text: 'Nice shot' });
    await expect(chatReceived).resolves.toMatchObject({ type: 'chat', text: 'Nice shot' });
    client.close();
  });
});

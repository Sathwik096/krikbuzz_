import type { Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Pool } from './db';
import { getBallsSince, getLastBall } from './ballsRepo';
import { toWire, type Ball } from './types';

const PING_INTERVAL_MS = 15_000;
const SEND_BUFFER_LIMIT = 1024 * 1024;
const RING_SIZE = 200;
const DEFAULT_MAX_CONNECTIONS = 2000;
const MAX_MATCH_ID_LENGTH = 50;

interface HubSocket extends WebSocket {
  isAlive: boolean;
  replaying: boolean;
  matchId: string;
  lastSent: number;
  liveBuffer: Ball[];
  liveEvents: string[];
}

export interface WsHubOptions {
  server: HttpServer;
  pool: Pool;
  transport?: HubFanoutTransport;
  allowedOrigins?: string[];
  maxConnections?: number;
}

export interface HubFanoutTransport {
  subscribe(onMessage: (message: string) => void): Promise<void>;
  publish(message: string): Promise<void>;
  close(): Promise<void>;
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<HubSocket>>();
  private readonly ring = new Map<string, Ball[]>();
  private readonly pingTimer: NodeJS.Timeout;
  private readonly instanceId = randomUUID();
  private readonly maxConnections: number;
  private readonly allowedOrigins: Set<string> | null;

  constructor(private readonly opts: WsHubOptions) {
    this.maxConnections = opts.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    this.allowedOrigins = opts.allowedOrigins ? new Set(opts.allowedOrigins) : null;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

    opts.server.on('upgrade', (request, socket, head) => {
      let url: URL;
      try {
        url = new URL(request.url ?? '/', 'http://localhost');
      } catch {
        socket.destroy();
        return;
      }
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      if (!this.isOriginAllowed(request)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      if (this.clientCount >= this.maxConnections) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(request, socket as Duplex, head, (ws) => {
        this.wss.emit('connection', ws, request);
      });
    });

    this.wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
      void this.connect(ws as HubSocket, request);
    });

    this.pingTimer = setInterval(() => {
      for (const sockets of this.rooms.values()) {
        for (const socket of sockets) {
          if (!socket.isAlive) {
            socket.terminate();
            this.remove(socket);
            continue;
          }
          socket.isAlive = false;
          socket.ping();
        }
      }
    }, PING_INTERVAL_MS);
    this.pingTimer.unref();
  }

  get clientCount(): number {
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  private isOriginAllowed(request: IncomingMessage): boolean {
    if (!this.allowedOrigins) return true;
    const origin = request.headers.origin;
    if (!origin) return true;
    if (this.allowedOrigins.has(origin)) return true;
    const host = request.headers.host;
    if (!host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  async start(): Promise<void> {
    await this.opts.transport?.subscribe((message) => this.receiveRemote(message));
  }

  private async connect(socket: HubSocket, request: IncomingMessage): Promise<void> {
    socket.isAlive = true;
    socket.replaying = true;
    socket.liveBuffer = [];
    socket.liveEvents = [];
    socket.lastSent = 0;

    socket.on('pong', () => {
      socket.isAlive = true;
    });
    socket.on('close', () => this.remove(socket));
    socket.on('error', (err) => {
      console.warn('[ws] Socket error:', err.message);
      this.remove(socket);
    });

    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const matchId = url.searchParams.get('matchId')?.trim();
      if (!matchId || matchId.length > MAX_MATCH_ID_LENGTH) {
        socket.close(1008, 'matchId is required');
        return;
      }

      const sinceParam = url.searchParams.get('since');
      let since = 0;
      if (sinceParam !== null) {
        if (!/^\d+$/.test(sinceParam)) {
          socket.close(1008, 'since must be a non-negative integer');
          return;
        }
        const parsedSince = Number(sinceParam);
        if (!Number.isSafeInteger(parsedSince)) {
          socket.close(1008, 'since must be a safe integer');
          return;
        }
        since = parsedSince;
      } else {
        const latest = await getLastBall(this.opts.pool, matchId);
        since = latest?.seq ?? 0;
      }

      if (socket.readyState !== WebSocket.OPEN) return;

      socket.matchId = matchId;
      socket.lastSent = since;

      let room = this.rooms.get(matchId);
      if (!room) {
        room = new Set();
        this.rooms.set(matchId, room);
      }
      room.add(socket);

      const ring = this.ring.get(matchId);
      const ringCanCover =
        ring && ring.length > 0 && ring[0].seq <= since + 1 && ring.some((ball) => ball.seq > since);
      const replay = ringCanCover
        ? ring.filter((ball) => ball.seq > since)
        : await getBallsSince(this.opts.pool, matchId, since);

      if (socket.readyState !== WebSocket.OPEN) {
        this.remove(socket);
        return;
      }

      for (const ball of replay) {
        if (ball.seq > socket.lastSent) this.send(socket, JSON.stringify(toWireWithType(ball)), ball.seq);
      }
      socket.replaying = false;
      for (const ball of socket.liveBuffer) {
        if (ball.seq > socket.lastSent) this.send(socket, JSON.stringify(toWireWithType(ball)), ball.seq);
      }
      socket.liveBuffer = [];
      for (const event of socket.liveEvents) this.sendEvent(socket, event);
      socket.liveEvents = [];
    } catch (err) {
      console.error('[ws] connection/replay failed', err);
      this.remove(socket);
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(1011, 'Replay failed');
      }
    }
  }

  publish(ball: Ball): void {
    this.fanoutBall(ball);
    this.publishRemote({ origin: this.instanceId, kind: 'ball', ball });
  }

  private fanoutBall(ball: Ball): void {
    let balls = this.ring.get(ball.matchId);
    if (!balls) {
      balls = [];
      this.ring.set(ball.matchId, balls);
    }
    balls.push(ball);
    if (balls.length > RING_SIZE) balls.splice(0, balls.length - RING_SIZE);

    const payload = JSON.stringify(toWireWithType(ball));
    const room = this.rooms.get(ball.matchId);
    if (!room) return;
    for (const socket of room) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (socket.replaying) {
        socket.liveBuffer.push(ball);
      } else if (ball.seq > socket.lastSent) {
        this.send(socket, payload, ball.seq);
      }
    }
  }

  publishEvent(matchId: string, event: object): void {
    this.fanoutEvent(matchId, event);
    this.publishRemote({ origin: this.instanceId, kind: 'event', matchId, event });
  }

  private fanoutEvent(matchId: string, event: object): void {
    const room = this.rooms.get(matchId);
    if (!room) return;
    const payload = JSON.stringify(event);
    for (const socket of room) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (socket.replaying) {
        socket.liveEvents.push(payload);
        continue;
      }
      this.sendEvent(socket, payload);
    }
  }

  private publishRemote(message: { origin: string; kind: 'ball'; ball: Ball } | {
    origin: string;
    kind: 'event';
    matchId: string;
    event: object;
  }): void {
    if (!this.opts.transport) return;
    void this.opts.transport.publish(JSON.stringify(message))
      .catch((err) => console.error('[ws] Redis fan-out publish failed:', err));
  }

  private receiveRemote(payload: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch (err) {
      console.error('[ws] Ignoring malformed Redis fan-out message:', err);
      return;
    }
    if (!isRecord(parsed) || typeof parsed.origin !== 'string') {
      console.error('[ws] Ignoring invalid Redis fan-out envelope');
      return;
    }
    if (parsed.origin === this.instanceId) return;

    if (parsed.kind === 'ball' && isBall(parsed.ball)) {
      this.fanoutBall(parsed.ball);
      return;
    }
    if (parsed.kind === 'event' && typeof parsed.matchId === 'string' && isRecord(parsed.event)) {
      this.fanoutEvent(parsed.matchId, parsed.event);
      return;
    }
    console.error('[ws] Ignoring invalid Redis fan-out payload');
  }

  private send(socket: HubSocket, payload: string, seq: number): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > SEND_BUFFER_LIMIT) {
      socket.close(1013, 'Send buffer limit exceeded');
      return;
    }
    socket.send(payload);
    socket.lastSent = Math.max(socket.lastSent, seq);
  }

  private sendEvent(socket: HubSocket, payload: string): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > SEND_BUFFER_LIMIT) {
      socket.close(1013, 'Send buffer limit exceeded');
      return;
    }
    socket.send(payload);
  }

  private remove(socket: HubSocket): void {
    if (!socket.matchId) return;
    const room = this.rooms.get(socket.matchId);
    if (!room) return;
    room.delete(socket);
    if (room.size === 0) this.rooms.delete(socket.matchId);
  }

  async close(): Promise<void> {
    clearInterval(this.pingTimer);
    for (const sockets of this.rooms.values()) {
      for (const socket of sockets) {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1001, 'Server shutting down');
        }
      }
    }
    this.rooms.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await this.opts.transport?.close();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBall(value: unknown): value is Ball {
  return isRecord(value)
    && typeof value.matchId === 'string'
    && typeof value.seq === 'number'
    && typeof value.innings === 'number'
    && typeof value.over === 'number'
    && typeof value.ballInOver === 'number'
    && typeof value.batter === 'string'
    && typeof value.nonStriker === 'string'
    && typeof value.bowler === 'string'
    && typeof value.runsBat === 'number'
    && typeof value.extras === 'number'
    && typeof value.isLegal === 'boolean'
    && (value.wicket === null || isRecord(value.wicket))
    && (typeof value.commentary === 'string' || value.commentary === null)
    && typeof value.createdAt === 'string';
}

function toWireWithType(ball: Ball) {
  return toWire(ball);
}

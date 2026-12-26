import { Router } from 'express';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { z } from 'zod';
import type { Pool } from './db';
import { HttpError, asyncHandler, parseBody } from './http';
import { requireAuth } from './auth';

const chatSchema = z.object({ text: z.string().trim().min(1).max(500) });
const limitSchema = z.coerce.number().int().min(1).max(100);
const WINDOW_MS = 10_000;
const MESSAGE_LIMIT = 5;
const MAX_RATE_LIMIT_USERS = 10_000;
const blockedTerms = ['fuck', 'shit', 'bitch', 'asshole', 'cunt', 'whore'];
const messageTimes = new Map<number, number[]>();

const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [userId, times] of messageTimes) {
    const recent = times.filter((time) => now - time < WINDOW_MS);
    if (recent.length === 0) messageTimes.delete(userId);
    else if (recent.length !== times.length) messageTimes.set(userId, recent);
  }
}, 60_000);
pruneTimer.unref();

export interface ChatMessage {
  type: 'chat';
  id: number;
  userId: number;
  userName: string;
  text: string;
  ts: string;
}

export async function clearChatHistory(pool: Pool): Promise<number> {
  const [result] = await pool.query<ResultSetHeader>('DELETE FROM chat_messages');
  return result.affectedRows;
}

function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[013457]/g, (char) => ({ '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't' })[char] ?? char)
    .replace(/[^a-z0-9]/g, '');
}

export function containsBlockedAbuse(text: string): boolean {
  const normalized = normalize(text);
  return blockedTerms.some((term) => normalized.includes(term));
}

function consumeRateLimit(userId: number, now = Date.now()): number {
  const recent = (messageTimes.get(userId) ?? []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= MESSAGE_LIMIT) {
    messageTimes.set(userId, recent);
    return Math.max(1, Math.ceil((WINDOW_MS - (now - recent[0])) / 1000));
  }
  if (!messageTimes.has(userId) && messageTimes.size >= MAX_RATE_LIMIT_USERS) {
    const oldest = messageTimes.keys().next().value;
    if (oldest !== undefined) messageTimes.delete(oldest);
  }
  recent.push(now);
  messageTimes.set(userId, recent);
  return 0;
}

async function classifyWithGemini(text: string): Promise<boolean | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL ?? 'gemini-helium',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Classify whether this match chat message contains targeted abuse, hate, or a threat. Return only JSON: {"abusive":true} or {"abusive":false}. Mere disagreement or criticism is not abuse.',
        },
        { role: 'user', content: text },
      ],
    }),
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error(`Gemini moderation returned HTTP ${response.status}`);
  const data = await response.json() as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const resultText = data.choices?.[0]?.message?.content;
  if (!resultText) throw new Error('Gemini moderation returned no classification');
  const result = JSON.parse(resultText) as { abusive?: unknown };
  if (typeof result.abusive !== 'boolean') throw new Error('Gemini moderation returned an invalid classification');
  return result.abusive;
}

export type ChatBroadcaster = (matchId: string, message: ChatMessage) => void;
export type ChatModerator = (text: string) => Promise<boolean | null>;

export function chatRouter(
  pool: Pool,
  secret: string,
  broadcast?: ChatBroadcaster,
  moderate: ChatModerator = classifyWithGemini,
): Router {
  const router = Router();

  router.get(
    '/:id/chat',
    asyncHandler(async (req, res) => {
      const matchId = String(req.params.id);
      const [matchRows] = await pool.query<RowDataPacket[]>('SELECT id FROM matches WHERE id = ?', [matchId]);
      if (!matchRows.length) throw new HttpError(404, 'Match not found');
      const parsedLimit = limitSchema.safeParse(req.query.limit ?? 50);
      if (!parsedLimit.success) throw new HttpError(400, 'limit must be an integer between 1 and 100');
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT c.id, c.user_id, u.name AS user_name, c.text, c.created_at
           FROM chat_messages c JOIN users u ON u.id = c.user_id
          WHERE c.match_id = ? ORDER BY c.id DESC LIMIT ?`,
        [matchId, parsedLimit.data],
      );
      res.json({
        messages: rows.reverse().map((row) => ({
          id: Number(row.id),
          userId: Number(row.user_id),
          userName: row.user_name,
          text: row.text,
          ts: new Date(row.created_at).toISOString(),
        })),
      });
    }),
  );

  router.post(
    '/:id/chat',
    requireAuth(secret),
    asyncHandler(async (req, res) => {
      const matchId = String(req.params.id);
      const [matchRows] = await pool.query<RowDataPacket[]>('SELECT id FROM matches WHERE id = ?', [matchId]);
      if (!matchRows.length) throw new HttpError(404, 'Match not found');
      const { text } = parseBody(chatSchema, req.body);
      const retryAfter = consumeRateLimit(req.user!.id);
      if (retryAfter) {
        res.setHeader('Retry-After', String(retryAfter));
        throw new HttpError(429, 'Chat rate limit exceeded; try again shortly');
      }
      if (containsBlockedAbuse(text)) throw new HttpError(422, 'Message was blocked by moderation');

      try {
        if (await moderate(text)) throw new HttpError(422, 'Message was blocked by moderation');
      } catch (err) {
        if (err instanceof HttpError) throw err;
        console.warn('[chat] AI moderation unavailable; allowing message after blocklist check:', err);
      }

      const [result] = await pool.query<ResultSetHeader>(
        'INSERT INTO chat_messages (match_id, user_id, text) VALUES (?, ?, ?)',
        [matchId, req.user!.id, text],
      );
      const message: ChatMessage = {
        type: 'chat',
        id: Number(result.insertId),
        userId: req.user!.id,
        userName: req.user!.name,
        text,
        ts: new Date().toISOString(),
      };
      broadcast?.(matchId, message);
      res.status(201).json({ message });
    }),
  );

  return router;
}

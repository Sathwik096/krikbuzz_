import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import type { Pool } from './db';
import { authRouter } from './auth';
import { errorHandler, notFound } from './http';
import { matchesRouter } from './matches';
import { chatRouter } from './chat';
import type { ChatModerator } from './chat';
import { predictionRouter } from './predictionRoutes';
import type { Simulator } from './simulator';
import { askRouter } from './askRoutes';
import type { QuestionClassifier } from './ai';
import { inningsSummaryRouter } from './inningsSummaries';
import { createRateLimiter } from './rateLimit';

export interface AppDeps {
  pool: Pool;
  jwtSecret: string;
  simulators: Map<string, Simulator>;
  broadcast?: (matchId: string, event: object) => void;
  moderateChat?: ChatModerator;
  classifyQuestion?: QuestionClassifier;
  corsOrigins?: string[];
  trustProxy?: boolean | number;
  enableRateLimit?: boolean;
  readinessCheck?: () => Promise<void>;
}

/** Builds the Express app. No globals, so tests can inject their own pool and simulators. */
export function createApp({
  pool,
  jwtSecret,
  simulators,
  broadcast,
  moderateChat,
  classifyQuestion,
  corsOrigins,
  trustProxy,
  enableRateLimit = false,
  readinessCheck,
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy !== undefined) {
    app.set('trust proxy', trustProxy);
  }
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        fontSrc: ["'self'", 'data:'],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  }));
  if (corsOrigins === undefined) {
    app.use(cors());
  } else if (corsOrigins.length === 0) {
    app.use(cors({ origin: false }));
  } else {
    const allowed = new Set(corsOrigins);
    app.use(cors({
      origin: (origin, callback) => {
        if (!origin || allowed.has(origin)) return callback(null, true);
        callback(null, false);
      },
    }));
  }
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      if (readinessCheck) await readinessCheck();
      res.json({ status: 'ok' });
    } catch (err) {
      console.error('[health] readiness check failed:', err);
      res.status(503).json({ status: 'unavailable' });
    }
  });

  if (enableRateLimit) {
    const authLimiter = createRateLimiter({
      windowMs: 60_000,
      max: 20,
      message: 'Too many authentication attempts; try again shortly',
    });
    const askLimiter = createRateLimiter({
      windowMs: 60_000,
      max: 20,
      message: 'Too many match questions; try again shortly',
    });
    app.use('/api/auth/login', authLimiter);
    app.use('/api/auth/signup', authLimiter);
    app.use('/api/matches/:id/ask', askLimiter);
  }

  app.use('/api/auth', authRouter(pool, jwtSecret));
  app.use('/api/matches', matchesRouter(pool, jwtSecret, simulators));
  app.use('/api/matches', predictionRouter(pool, jwtSecret, broadcast));
  app.use('/api/matches', chatRouter(pool, jwtSecret, broadcast, moderateChat));
  app.use('/api/matches', askRouter(pool, classifyQuestion));
  app.use('/api/matches', inningsSummaryRouter(pool));

  app.use('/api', notFound);
  const clientDist = path.resolve(__dirname, '..', '..', 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    const assetsDir = path.join(clientDist, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use('/assets', express.static(assetsDir, { maxAge: '1y', immutable: true }));
    }
    app.get('/sw.js', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'sw.js'));
    });
    app.get('/manifest.webmanifest', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/manifest+json');
      res.sendFile(path.join(clientDist, 'manifest.webmanifest'));
    });
    app.use(express.static(clientDist, {
      index: false,
      maxAge: '1h',
    }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }
  app.use(errorHandler);
  return app;
}

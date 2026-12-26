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

export interface AppDeps {
  pool: Pool;
  jwtSecret: string;
  simulators: Map<string, Simulator>;
  broadcast?: (matchId: string, event: object) => void;
  moderateChat?: ChatModerator;
  classifyQuestion?: QuestionClassifier;
}

/** Builds the Express app. No globals, so tests can inject their own pool and simulators. */
export function createApp({ pool, jwtSecret, simulators, broadcast, moderateChat, classifyQuestion }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter(pool, jwtSecret));
  app.use('/api/matches', matchesRouter(pool, jwtSecret, simulators));
  app.use('/api/matches', predictionRouter(pool, jwtSecret, broadcast));
  app.use('/api/matches', chatRouter(pool, jwtSecret, broadcast, moderateChat));
  app.use('/api/matches', askRouter(pool, classifyQuestion));
  app.use('/api/matches', inningsSummaryRouter(pool));

  app.use('/api', notFound);
  const clientDist = path.resolve(__dirname, '..', '..', 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}

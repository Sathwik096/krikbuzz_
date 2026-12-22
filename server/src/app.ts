import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Express } from 'express';
import type { Pool } from './db';
import { authRouter } from './auth';
import { errorHandler, notFound } from './http';
import { matchesRouter } from './matches';
import type { Simulator } from './simulator';

export interface AppDeps {
  pool: Pool;
  jwtSecret: string;
  simulators: Map<string, Simulator>;
}

/** Builds the Express app. No globals, so tests can inject their own pool and simulators. */
export function createApp({ pool, jwtSecret, simulators }: AppDeps): Express {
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

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}

import type { RequestHandler } from 'express';
import { HttpError } from './http';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  message?: string;
  maxEntries?: number;
}

/** Zero-dependency in-memory fixed-window rate limiter per client IP. */
export function createRateLimiter(opts: RateLimiterOptions): RequestHandler {
  const buckets = new Map<string, RateLimitBucket>();
  const maxEntries = opts.maxEntries ?? 10_000;
  const message = opts.message ?? 'Too many requests; please try again shortly';

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, Math.max(opts.windowMs, 30_000));
  cleanup.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && buckets.size >= maxEntries) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
      bucket = { count: 0, resetAt: now + opts.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    if (bucket.count > opts.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return next(new HttpError(429, message));
    }

    next();
  };
}

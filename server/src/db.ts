import mysql from 'mysql2/promise';
import type { Pool } from 'mysql2/promise';

export type { Pool };

export function createPool(url: string, opts: { ssl?: boolean; connectionLimit?: number } = {}): Pool {
  return mysql.createPool({
    uri: url,
    connectionLimit: opts.connectionLimit ?? 10,
    waitForConnections: true,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    connectTimeout: 10_000,
    charset: 'utf8mb4',
    timezone: 'Z', // store and read all timestamps as UTC
    ssl: opts.ssl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
  });
}

/** MySQL duplicate-key error (errno 1062). Used for 409s and race-safe inserts. */
export function isDuplicateKey(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ER_DUP_ENTRY';
}

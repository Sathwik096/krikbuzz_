import 'dotenv/config';

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer (received "${raw}")`);
  }
  return parsed;
}

function requiredInProd(raw: string | undefined, fallback: string, name: string): string {
  const value = raw?.trim();
  if (value) return value;
  if (isProd) throw new Error(`${name} must be set when NODE_ENV=production`);
  return fallback;
}

function jwtSecret(): string {
  const value = env.JWT_SECRET?.trim();
  if (isProd) {
    if (!value) throw new Error('JWT_SECRET must be set when NODE_ENV=production');
    if (value.length < 16 || value === 'dev-only-insecure-secret' || value.startsWith('change-me')) {
      throw new Error('JWT_SECRET must be a strong random string (at least 16 characters) in production');
    }
    return value;
  }
  return value || 'dev-only-insecure-secret';
}

function parseCorsOrigins(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return isProd ? [] : undefined;
  const trimmed = raw.trim();
  if (!trimmed) return isProd ? [] : undefined;
  return trimmed
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function parseTrustProxy(raw: string | undefined): boolean | number {
  if (raw === undefined || raw.trim() === '') return isProd ? 1 : false;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return 1;
  if (normalized === 'false') return false;
  const hops = Number(normalized);
  if (Number.isInteger(hops) && hops >= 0) return hops;
  throw new Error(`TRUST_PROXY must be true, false, or a non-negative integer (received "${raw}")`);
}

export const config = {
  isProd,
  port: positiveInt(env.PORT, 3000, 'PORT'),
  databaseUrl: requiredInProd(env.DATABASE_URL, 'mysql://root:root@127.0.0.1:3306/krikbuzz', 'DATABASE_URL'),
  dbSsl: env.DB_SSL === 'true',
  dbConnectionLimit: positiveInt(env.DB_CONNECTION_LIMIT, 10, 'DB_CONNECTION_LIMIT'),
  redisUrl: env.REDIS_URL?.trim() || undefined,
  jwtSecret: jwtSecret(),
  corsOrigins: parseCorsOrigins(env.CORS_ORIGIN),
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  clearChatOnStart: env.CLEAR_CHAT_ON_START === 'true',
  aiCommentary: env.AI_COMMENTARY !== 'false',
  admin: {
    email: env.ADMIN_EMAIL?.trim() || undefined,
    password: env.ADMIN_PASSWORD || undefined,
    name: env.ADMIN_NAME?.trim() || 'Admin',
  },
  sim: {
    matchId: 'demo',
    autostart: env.SIM_AUTOSTART !== 'false',
    intervalMs: positiveInt(env.SIM_INTERVAL_MS, 2500, 'SIM_INTERVAL_MS'),
    oversPerInnings: positiveInt(env.SIM_OVERS, 10, 'SIM_OVERS'),
  },
};

import 'dotenv/config';

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function jwtSecret(): string {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  if (isProd) throw new Error('JWT_SECRET must be set when NODE_ENV=production');
  return 'dev-only-insecure-secret';
}

export const config = {
  isProd,
  port: Number(env.PORT ?? 3000),
  databaseUrl: env.DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3306/krikbuzz',
  dbSsl: env.DB_SSL === 'true',
  redisUrl: env.REDIS_URL || undefined,
  jwtSecret: jwtSecret(),
  admin: {
    email: env.ADMIN_EMAIL,
    password: env.ADMIN_PASSWORD,
    name: env.ADMIN_NAME ?? 'Admin',
  },
  sim: {
    matchId: 'demo',
    autostart: env.SIM_AUTOSTART !== 'false',
    intervalMs: Number(env.SIM_INTERVAL_MS ?? 2500),
    oversPerInnings: Number(env.SIM_OVERS ?? 10),
  },
};

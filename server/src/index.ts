import http from 'node:http';
import { createApp } from './app';
import { config } from './config';
import { createPool } from './db';
import { ensureSeed } from './seed';
import { Simulator } from './simulator';
import { WsHub } from './wsHub';

async function main() {
  const pool = createPool(config.databaseUrl, { ssl: config.dbSsl });
  await ensureSeed(pool, { oversPerInnings: config.sim.oversPerInnings, admin: config.admin });

  const sim = new Simulator(pool, {
    matchId: config.sim.matchId,
    intervalMs: config.sim.intervalMs,
    oversPerInnings: config.sim.oversPerInnings,
  });
  await sim.init();

  const simulators = new Map([[sim.matchId, sim]]);
  const app = createApp({ pool, jwtSecret: config.jwtSecret, simulators });
  const server = http.createServer(app);
  const hub = new WsHub({ server, pool });
  sim.on('ball', (ball) => hub.publish(ball));

  server.listen(config.port, () => {
    console.log(`Krikbuzz Live API listening on :${config.port}`);
    if (config.sim.autostart) {
      sim.start();
      console.log(`Simulator running for match "${sim.matchId}" (1 ball / ${config.sim.intervalMs} ms)`);
    }
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    sim.stop();
    hub.close();
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});

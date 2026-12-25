import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { createApp } from './app';
import { config } from './config';
import { createPool } from './db';
import { ensureSeed } from './seed';
import { Simulator } from './simulator';
import { WsHub } from './wsHub';
import { scoreCompletedOver } from './predictions';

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
  const server = http.createServer();
  const hub = new WsHub({ server, pool });
  const app = createApp({
    pool,
    jwtSecret: config.jwtSecret,
    simulators,
    broadcast: (matchId, event) => hub.publishEvent(matchId, event),
  });
  server.on('request', app);
  sim.on('ball', (ball) => {
    hub.publish(ball);
    if (ball.ballInOver === 6 || ball.wicket) {
      void scoreCompletedOver(pool, ball.matchId, ball.innings, ball.over, config.sim.oversPerInnings)
        .then((result) => {
          if (result.scored) hub.publishEvent(ball.matchId, { type: 'leaderboard', leaderboard: result.leaderboard });
        })
        .catch((err) => console.error('[predictions] Failed to score completed over:', err));
    }
  });

  const lanAddresses = [...new Set(
    Object.values(networkInterfaces())
      .flatMap((interfaces) => interfaces ?? [])
      .filter(({ family, internal, address }) =>
        family === 'IPv4' && !internal && !address.startsWith('169.254.'),
      )
      .map(({ address }) => address),
  )];

  server.listen(config.port, '0.0.0.0', () => {
    console.log('Krikbuzz Live API listening:');
    console.log(`  Local:   http://localhost:${config.port}`);
    if (lanAddresses.length > 0) {
      for (const address of lanAddresses) {
        console.log(`  Network: http://${address}:${config.port}`);
      }
    } else {
      console.log('  Network: no non-loopback IPv4 address found');
    }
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

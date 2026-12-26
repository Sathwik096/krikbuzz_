import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { config } from './config';

/** `npm run db:init` applies schema.sql. It is idempotent, so it is safe to re-run. */
async function main() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  const conn = await mysql.createConnection({
    uri: config.databaseUrl,
    multipleStatements: true,
    connectTimeout: 10_000,
    charset: 'utf8mb4',
    ssl: config.dbSsl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
  });
  try {
    await conn.query(sql);
    console.log('Schema applied.');
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('db:init failed:', err);
  process.exit(1);
});

import bcrypt from 'bcryptjs';
import type { Pool } from './db';

/** Idempotent boot-time seed: the demo match, and the admin account when ADMIN_EMAIL/ADMIN_PASSWORD are set. */
export async function ensureSeed(
  pool: Pool,
  opts: { oversPerInnings: number; admin: { email?: string; password?: string; name: string } },
): Promise<void> {
  await pool.query(
    `INSERT INTO matches (id, name, team_a, team_b, status, overs_per_innings)
     VALUES ('demo', 'Mumbai Mavericks vs Delhi Dynamos (Live Demo)', 'Mumbai Mavericks', 'Delhi Dynamos', 'live', ?)
     ON DUPLICATE KEY UPDATE overs_per_innings = VALUES(overs_per_innings), status = 'live'`,
    [opts.oversPerInnings],
  );

  const { email, password, name } = opts.admin;
  if (email && password) {
    const hash = await bcrypt.hash(password, 10);
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, 'admin')
       ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'admin'`,
      [email.trim().toLowerCase(), hash, name],
    );
  }
}

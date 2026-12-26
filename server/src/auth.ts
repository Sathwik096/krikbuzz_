import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { Pool } from './db';
import { isDuplicateKey } from './db';
import { HttpError, asyncHandler, parseBody } from './http';

export type Role = 'fan' | 'admin';

export interface AuthUser {
  id: number;
  role: Role;
  name: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

const BCRYPT_COST = 10;
// Compared against when the email is unknown, so login timing does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST);

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(6).max(72), // bcrypt only uses the first 72 bytes
  name: z.string().trim().min(1).max(100),
});
const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(1).max(72),
});

interface PublicUser {
  id: number;
  email: string;
  name: string;
  role: Role;
}

export function signToken(user: PublicUser, secret: string): string {
  return jwt.sign({ role: user.role, name: user.name }, secret, {
    algorithm: 'HS256',
    subject: String(user.id),
    expiresIn: '7d',
  });
}

/** Bearer-token middleware. The role comes from the signed token, never from the request body. */
export function requireAuth(secret: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return next(new HttpError(401, 'Missing bearer token'));
    try {
      const claims = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
      const id = Number(claims.sub);
      if (!Number.isSafeInteger(id) || id <= 0) return next(new HttpError(401, 'Invalid or expired token'));
      const role: Role = claims.role === 'admin' ? 'admin' : 'fan';
      req.user = { id, role, name: String(claims.name ?? '') };
      next();
    } catch {
      next(new HttpError(401, 'Invalid or expired token'));
    }
  };
}

export function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Not authenticated'));
    if (req.user.role !== role) return next(new HttpError(403, `Requires ${role} role`));
    next();
  };
}

export function authRouter(pool: Pool, secret: string): Router {
  const router = Router();

  router.post(
    '/signup',
    asyncHandler(async (req, res) => {
      const { email, password, name } = parseBody(signupSchema, req.body);
      const hash = await bcrypt.hash(password, BCRYPT_COST);
      try {
        // Role is always 'fan' here. Admins are created only through the ADMIN_* environment variables.
        const [result] = await pool.query<ResultSetHeader>(
          "INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, 'fan')",
          [email, hash, name],
        );
        const user: PublicUser = { id: result.insertId, email, name, role: 'fan' };
        res.status(201).json({ token: signToken(user, secret), user });
      } catch (err) {
        if (isDuplicateKey(err)) throw new HttpError(409, 'Email already registered');
        throw err;
      }
    }),
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const { email, password } = parseBody(loginSchema, req.body);
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT id, email, name, role, password_hash FROM users WHERE email = ?',
        [email],
      );
      const row = rows[0];
      const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);
      if (!row || !ok) throw new HttpError(401, 'Invalid email or password');
      const user: PublicUser = { id: Number(row.id), email: row.email, name: row.name, role: row.role };
      res.json({ token: signToken(user, secret), user });
    }),
  );

  router.get(
    '/me',
    requireAuth(secret),
    asyncHandler(async (req, res) => {
      const [rows] = await pool.query<RowDataPacket[]>('SELECT id, email, name, role FROM users WHERE id = ?', [
        req.user!.id,
      ]);
      if (!rows[0]) throw new HttpError(401, 'User no longer exists');
      res.json({ user: { id: Number(rows[0].id), email: rows[0].email, name: rows[0].name, role: rows[0].role } });
    }),
  );

  return router;
}

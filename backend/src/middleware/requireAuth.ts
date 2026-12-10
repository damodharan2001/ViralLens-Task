import type { NextFunction, Request, Response } from "express";
import { pool } from "../db/index.js";
import { SESSION_COOKIE, verifySession } from "../lib/auth.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. Every data query must filter by this. */
      userId?: string;
    }
  }
}

/**
 * Rejects the request unless it carries a valid session for a user that
 * still exists. The user id comes only from the signed token, never from
 * the request body or URL, so one user can't ask for another's data.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const userId = verifySession(req.cookies?.[SESSION_COOKIE]);
  if (!userId) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  const { rowCount } = await pool.query("SELECT 1 FROM users WHERE id = $1", [userId]);
  if (!rowCount) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  req.userId = userId;
  next();
}

/** For handlers behind requireAuth: the signed-in user's id. */
export function userIdOf(req: Request): string {
  if (!req.userId) throw new Error("userIdOf called on a route without requireAuth");
  return req.userId;
}

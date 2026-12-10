import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db/index.js";
import {
  SESSION_COOKIE,
  hashPassword,
  sessionCookieOptions,
  signSession,
  verifyPassword,
} from "../lib/auth.js";
import { requireAuth, userIdOf } from "../middleware/requireAuth.js";

export const authRouter = Router();

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

// Slow down password guessing: 20 attempts per 15 minutes per IP.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many attempts. Try again in a few minutes." },
});

authRouter.post("/signup", authLimiter, async (req, res) => {
  const parsed = Credentials.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  const { email, password } = parsed.data;
  const hash = await hashPassword(password);
  const { rows } = await pool.query<{ id: string; email: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email`,
    [email, hash],
  );
  if (!rows[0]) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }
  res.cookie(SESSION_COOKIE, signSession(rows[0].id), sessionCookieOptions);
  res.status(201).json({ user: rows[0] });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = Credentials.safeParse(req.body);
  // Same message for every failure, so the response doesn't reveal which
  // emails have accounts.
  const fail = () => res.status(401).json({ error: "Invalid email or password" });
  if (!parsed.success) return void fail();

  const { email, password } = parsed.data;
  const { rows } = await pool.query<{ id: string; email: string; password_hash: string }>(
    "SELECT id, email, password_hash FROM users WHERE email = $1",
    [email],
  );
  const user = rows[0];
  if (!(await verifyPassword(password, user?.password_hash ?? null))) return void fail();

  res.cookie(SESSION_COOKIE, signSession(user.id), sessionCookieOptions);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/logout", (_req, res) => {
  const { maxAge: _maxAge, ...opts } = sessionCookieOptions;
  res.clearCookie(SESSION_COOKIE, opts);
  res.status(204).end();
});

/**
 * Delete the account and everything in it: documents, chunks, embeddings,
 * conversations and messages all cascade from the user row. Requires the
 * password, so a stolen session alone can't wipe an account.
 */
authRouter.delete("/account", requireAuth, authLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const password = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
  const { rows } = await pool.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [userId]);
  if (!password.success || !(await verifyPassword(password.data.password, rows[0]?.password_hash ?? null))) {
    res.status(401).json({ error: "Wrong password." });
    return;
  }
  await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  const { maxAge: _maxAge, ...opts } = sessionCookieOptions;
  res.clearCookie(SESSION_COOKIE, opts);
  res.json({ deleted: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await pool.query("SELECT id, email FROM users WHERE id = $1", [userIdOf(req)]);
  res.json({ user: rows[0] });
});

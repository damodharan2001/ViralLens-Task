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
import { chatOptions, chatTarget, checkOpenAiKey } from "../lib/llm.js";
import { encryptSecret, keyHint } from "../lib/userKeys.js";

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

/** The AI switch's state for this user. Never includes the key itself. */
async function aiSettings(userId: string) {
  const { rows } = await pool.query<{ ai_choice: string; openai_key_hint: string | null }>(
    "SELECT ai_choice, openai_key_hint FROM users WHERE id = $1",
    [userId],
  );
  const hint = rows[0]?.openai_key_hint ?? null;
  const options = chatOptions(hint !== null);
  // The choice in effect: a saved "openai" falls back if no key works now.
  const ready = options.find((o) => o.id === rows[0]?.ai_choice)?.ready;
  return { choice: ready ? rows[0].ai_choice : chatTarget(null).choice, options, keyHint: hint };
}

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await pool.query("SELECT id, email FROM users WHERE id = $1", [userIdOf(req)]);
  if (!rows[0]) return void res.status(404).json({ error: "Account not found." });
  res.json({ user: rows[0], ai: await aiSettings(userIdOf(req)) });
});

const AiChoiceBody = z.object({ choice: z.enum(["local", "openai"]) });

/** The AI switch in the website header. Applies to this user's questions only. */
authRouter.put("/ai", requireAuth, async (req, res) => {
  const userId = userIdOf(req);
  const parsed = AiChoiceBody.safeParse(req.body);
  const current = await aiSettings(userId);
  const option = parsed.success ? current.options.find((o) => o.id === parsed.data.choice) : undefined;
  if (!parsed.success || !option) {
    return void res.status(400).json({ error: "That AI isn't available on this server." });
  }
  if (!option.ready) {
    return void res.status(400).json({ error: "Add your OpenAI API key first.", needsKey: true });
  }
  await pool.query("UPDATE users SET ai_choice = $2 WHERE id = $1", [userId, parsed.data.choice]);
  res.json({ ai: await aiSettings(userId) });
});

// Each check is a call to OpenAI; stop the form being used to test stolen keys.
const keyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => userIdOf(req),
  message: { error: "Too many key checks. Wait 15 minutes and try again." },
});

const KeyBody = z.object({
  key: z
    .string()
    .trim()
    .min(20, "That doesn't look like an OpenAI API key. It usually starts with sk-.")
    .max(400, "That doesn't look like an OpenAI API key.")
    .regex(/^\S+$/, "Paste only the key, without spaces."),
});

/** Save the user's own OpenAI key (after checking it works) and switch to OpenAI. */
authRouter.put("/openai-key", requireAuth, keyLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const parsed = KeyBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0].message });
  const problem = await checkOpenAiKey(parsed.data.key);
  if (problem) return void res.status(400).json({ error: problem });
  await pool.query(
    "UPDATE users SET openai_key_enc = $2, openai_key_hint = $3, ai_choice = 'openai' WHERE id = $1",
    [userId, encryptSecret(parsed.data.key), keyHint(parsed.data.key)],
  );
  res.json({ ai: await aiSettings(userId) });
});

/** Forget the user's key. They go back to the local AI unless the server has a key. */
authRouter.delete("/openai-key", requireAuth, async (req, res) => {
  const userId = userIdOf(req);
  await pool.query("UPDATE users SET openai_key_enc = NULL, openai_key_hint = NULL WHERE id = $1", [userId]);
  const after = await aiSettings(userId);
  await pool.query("UPDATE users SET ai_choice = $2 WHERE id = $1", [userId, after.choice]);
  res.json({ ai: after });
});

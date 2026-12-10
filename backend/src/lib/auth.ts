import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { CookieOptions } from "express";
import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import { pool } from "../db/index.js";

export const SESSION_COOKIE = "session";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const BCRYPT_COST = 12;

// Compared against when the email is unknown, so a login for a missing
// account takes as long as one with a wrong password (no user enumeration).
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_COST);

let jwtSecret: string | null = config.JWT_SECRET ?? null;

/**
 * Use JWT_SECRET if set; otherwise load the generated one from the database,
 * creating it on first start. Concurrent first starts agree via the
 * primary key (ON CONFLICT keeps the first one written).
 */
export async function initSessionSecret(): Promise<void> {
  if (jwtSecret) return;
  await pool.query(
    "INSERT INTO app_secrets (name, value) VALUES ('jwt', $1) ON CONFLICT (name) DO NOTHING",
    [randomBytes(48).toString("base64url")],
  );
  const { rows } = await pool.query<{ value: string }>("SELECT value FROM app_secrets WHERE name = 'jwt'");
  jwtSecret = rows[0].value;
}

function secret(): string {
  if (!jwtSecret) throw new Error("initSessionSecret() must run before handling requests");
  return jwtSecret;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  return bcrypt.compare(password, hash ?? DUMMY_HASH).then((ok) => ok && hash !== null);
}

export function signSession(userId: string): string {
  return jwt.sign({}, secret(), {
    subject: userId,
    expiresIn: SESSION_TTL_SECONDS,
    algorithm: "HS256",
  });
}

/** Returns the user id, or null if the token is missing, forged or expired. */
export function verifySession(token: string | undefined): string | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, secret(), { algorithms: ["HS256"] });
    return typeof payload === "object" && typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

export const sessionCookieOptions: CookieOptions = {
  httpOnly: true, // not readable from page JS, so XSS can't steal it
  sameSite: "lax", // not sent on cross-site POSTs (CSRF)
  secure: config.COOKIE_SECURE, // true when served over https
  path: "/",
  maxAge: SESSION_TTL_SECONDS * 1000,
};

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { pool } from "../db/index.js";

/**
 * Users' own OpenAI keys, encrypted at rest (AES-256-GCM). The encryption key
 * is generated on first start and kept in app_secrets, like the session key.
 *
 * What this protects against: keys showing up in a users-table export, a
 * query log or a support screenshot. What it doesn't: someone with the whole
 * database AND app_secrets. Keys are never sent back to the browser (only a
 * hint like "sk-…a1b2") and never logged.
 */
let encKey: Buffer | null = null;

export async function initKeyEncryption(): Promise<void> {
  if (encKey) return;
  await pool.query(
    "INSERT INTO app_secrets (name, value) VALUES ('user_key_encryption', $1) ON CONFLICT (name) DO NOTHING",
    [randomBytes(32).toString("base64")],
  );
  const { rows } = await pool.query<{ value: string }>("SELECT value FROM app_secrets WHERE name = 'user_key_encryption'");
  encKey = Buffer.from(rows[0].value, "base64");
}

function key(): Buffer {
  if (!encKey) throw new Error("initKeyEncryption() must run before handling requests");
  return encKey;
}

/** "v1.<iv>.<tag>.<ciphertext>", all base64url. */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv, c.getAuthTag(), ct].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, ct] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("unknown secret format");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

/** Enough to recognise which key it is, not enough to use it. */
export const keyHint = (k: string) => `${k.slice(0, 3)}…${k.slice(-4)}`;

/** For unit tests only. */
export function setKeyForTests(k: Buffer) {
  encKey = k;
}

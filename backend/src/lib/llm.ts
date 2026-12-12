import OpenAI from "openai";
import { ai, config, EMBEDDING_DIM } from "../config.js";
import { pool } from "../db/index.js";
import { decryptSecret } from "./userKeys.js";

/**
 * The server's own AI, per LLM_PROVIDER: Ollama (default) or OpenAI. Always
 * used for search embeddings; also the "local" chat choice.
 */
export const llm = new OpenAI({
  baseURL: ai.baseURL,
  apiKey: ai.apiKey,
  timeout: ai.provider === "ollama" ? config.LLM_TIMEOUT_SECONDS * 1000 : 120_000,
  // A request that timed out on a slow CPU will time out again; one retry
  // still covers a dropped connection without tripling the wait.
  maxRetries: ai.provider === "ollama" ? 1 : 2,
});

// nomic-embed-text is trained with task prefixes; without them retrieval
// quality drops noticeably. Other models get the text as-is.
const usesNomicPrefixes = ai.embeddingModel.includes("nomic");
const docPrefix = usesNomicPrefixes ? "search_document: " : "";
const queryPrefix = usesNomicPrefixes ? "search_query: " : "";

const BATCH = 32;

async function embed(inputs: string[], onProgress?: (done: number, total: number) => void): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < inputs.length; i += BATCH) {
    const res = await llm.embeddings.create({
      model: ai.embeddingModel,
      input: inputs.slice(i, i + BATCH),
      ...(ai.embeddingDimensions ? { dimensions: ai.embeddingDimensions } : {}),
    });
    // Keep input order even if the server reorders.
    const batch = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    for (const v of batch) {
      if (v.length !== EMBEDDING_DIM) {
        throw new Error(
          `Embedding model ${ai.embeddingModel} returned ${v.length} dimensions, ` +
            `but the database expects ${EMBEDDING_DIM}. Use a ${EMBEDDING_DIM}-dim model or change EMBEDDING_DIM and the schema.`,
        );
      }
    }
    out.push(...batch);
    onProgress?.(out.length, inputs.length);
  }
  return out;
}

export const embedDocuments = (texts: string[], onProgress?: (done: number, total: number) => void) =>
  embed(texts.map((t) => docPrefix + t), onProgress);
export const embedQuery = async (text: string) => (await embed([queryPrefix + text]))[0];

/** pgvector literal: '[0.1,0.2,...]' */
export const toVector = (v: number[]) => `[${v.join(",")}]`;

const PROBE = "Embedding space probe: Annual leave is 23 days after 4 years. Holiday 12, Berlin, 2026-12-10.";
/** Same server gives ~0.0000; different servers gave 0.03-0.34 in testing. */
const SAME_SPACE_MAX_DISTANCE = 0.002;

let spacePromise: Promise<number> | null = null;

/**
 * Id of the embedding space the current model server produces (see
 * embedding_spaces in schema.sql). Computed once; retried if the model
 * server was unreachable.
 */
export function currentEmbeddingSpace(): Promise<number> {
  spacePromise ??= (async () => {
    const [probe] = await embedDocuments([PROBE]);
    const vec = toVector(probe);
    const { rows } = await pool.query<{ id: number }>(
      `SELECT id FROM embedding_spaces
       WHERE model = $1 AND (probe <=> $2::vector) < $3
       ORDER BY probe <=> $2::vector LIMIT 1`,
      [ai.embeddingModel, vec, SAME_SPACE_MAX_DISTANCE],
    );
    if (rows[0]) return rows[0].id;
    const ins = await pool.query<{ id: number }>(
      "INSERT INTO embedding_spaces (model, probe) VALUES ($1, $2::vector) RETURNING id",
      [ai.embeddingModel, vec],
    );
    console.log(`new embedding space ${ins.rows[0].id} (${ai.embeddingModel} @ ${ai.baseURL})`);
    return ins.rows[0].id;
  })().catch((e) => {
    spacePromise = null;
    throw e;
  });
  return spacePromise;
}

// ---- Chat model per user ---------------------------------------------------
//
// Each user picks which AI writes their answers (the switch in the website
// header). OpenAI needs a key: the user's own, entered on the website, or one
// the person running the app set up for everyone (scripts/use-openai.sh).
// Search always uses the server's embeddings, so switching needs no
// re-indexing, and only the passages that match a question (never whole
// files) reach OpenAI.

export type AiChoice = "local" | "openai";
export type ChatTarget = { choice: AiChoice; client: OpenAI; model: string };
export type AiOption = { id: AiChoice; label: string; model: string; ready: boolean };

const openaiClient = (apiKey: string) =>
  new OpenAI({ baseURL: config.OPENAI_BASE_URL, apiKey, timeout: 120_000, maxRetries: 2 });

const serverKey = config.OPENAI_API_KEY?.trim();
const serverOpenai: ChatTarget | null = serverKey
  ? { choice: "openai", client: ai.provider === "openai" ? llm : openaiClient(serverKey), model: config.OPENAI_CHAT_MODEL }
  : null;
// With LLM_PROVIDER=openai there is no local model to offer.
const localChat: ChatTarget | null = ai.provider === "ollama" ? { choice: "local", client: llm, model: ai.chatModel } : null;
/** Cleared at startup if the server's OpenAI key doesn't work. */
let serverOpenaiUsable = serverOpenai !== null;

export const defaultChat: ChatTarget = (localChat ?? serverOpenai)!;

/** What the switch shows. OpenAI is "ready" once a working key exists. */
export function chatOptions(userHasKey: boolean): AiOption[] {
  const out: AiOption[] = [];
  if (localChat) out.push({ id: "local", label: "Local AI", model: localChat.model, ready: true });
  out.push({ id: "openai", label: "OpenAI", model: config.OPENAI_CHAT_MODEL, ready: userHasKey || (serverOpenai !== null && serverOpenaiUsable) });
  return out;
}

/** The chat model for a choice, or the default if that choice can't run now. */
export function chatTarget(choice: string | null | undefined, userKey?: string | null): ChatTarget {
  if (choice === "openai") {
    if (userKey) return { choice: "openai", client: openaiClient(userKey), model: config.OPENAI_CHAT_MODEL };
    if (serverOpenai && serverOpenaiUsable) return serverOpenai;
  }
  if (choice === "local" && localChat) return localChat;
  return defaultChat;
}

/** The chat model this user picked, with their own key if they added one. */
export async function chatTargetFor(userId: string): Promise<ChatTarget> {
  const { rows } = await pool.query<{ ai_choice: string; openai_key_enc: string | null }>(
    "SELECT ai_choice, openai_key_enc FROM users WHERE id = $1",
    [userId],
  );
  const enc = rows[0]?.openai_key_enc;
  let userKey: string | null = null;
  if (enc && rows[0].ai_choice === "openai") {
    try {
      userKey = decryptSecret(enc);
    } catch {
      console.error(`could not decrypt the OpenAI key of user ${userId}; using the default AI`);
    }
  }
  return chatTarget(rows[0]?.ai_choice, userKey);
}

/**
 * Check a key a user pasted into the website. Returns null if it works, or a
 * sentence to show them. Never includes OpenAI's raw error text, which can
 * echo part of the key.
 */
export async function checkOpenAiKey(apiKey: string): Promise<string | null> {
  try {
    await ping({ choice: "openai", client: openaiClient(apiKey), model: config.OPENAI_CHAT_MODEL });
    return null;
  } catch (e) {
    if (e instanceof OpenAI.AuthenticationError)
      return "OpenAI didn't accept this key. Copy it again from platform.openai.com/api-keys and paste it here.";
    if (e instanceof OpenAI.RateLimitError && /quota|billing/i.test(e.message))
      return "This key works, but its OpenAI account has no credit. Add billing at platform.openai.com, then try again.";
    if (e instanceof OpenAI.RateLimitError) return "OpenAI is busy for this key right now. Wait a minute and try again.";
    if (e instanceof OpenAI.NotFoundError || e instanceof OpenAI.PermissionDeniedError)
      return `This key can't use ${config.OPENAI_CHAT_MODEL}. Check the key's project permissions at platform.openai.com.`;
    if (e instanceof OpenAI.APIConnectionError) return "Couldn't reach OpenAI from the server. Try again in a moment.";
    console.error("OpenAI key check failed:", e instanceof OpenAI.APIError ? `HTTP ${e.status}` : e);
    return "Couldn't check the key with OpenAI. Try again in a moment.";
  }
}

function explain(e: unknown, name: string, models: string, fix: string): string {
  if (e instanceof OpenAI.AuthenticationError) return `${name} rejected the API key. ${fix}`;
  if (e instanceof OpenAI.RateLimitError && /quota|billing/i.test(e.message))
    return `The ${name} account has no credit left (insufficient quota). Add billing, or ${fix}`;
  if (e instanceof OpenAI.NotFoundError || e instanceof OpenAI.PermissionDeniedError)
    return `Model ${models} is not available on ${name} with this key. ${fix}`;
  if (e instanceof OpenAI.APIConnectionError) return `Could not reach ${name}. ${fix}`;
  return `${name} check failed: ${e instanceof Error ? e.message : String(e)}. ${fix}`;
}

function ping(t: ChatTarget) {
  return t.client.chat.completions.create({ model: t.model, max_tokens: 1, messages: [{ role: "user", content: "ok" }] });
}

/**
 * One tiny embedding and one 1-token chat call, so a wrong key, an account
 * without credit or a missing model shows up at startup as a sentence saying
 * what to do, not as a failed upload later.
 *
 * fatal: the server's own AI doesn't work (nothing would). warning: OpenAI
 * was set up as an extra choice but doesn't work, so it isn't offered.
 */
export async function checkAiProvider(): Promise<{ fatal: string | null; warning: string | null }> {
  const name = ai.provider === "openai" ? "OpenAI" : "Ollama";
  const fix =
    ai.provider === "openai"
      ? "Run `sh scripts/use-openai.sh` to enter a working key."
      : "Check that Ollama is running and the models are pulled (see README).";
  let fatal: string | null = null;
  let warning: string | null = null;
  try {
    await embed(["ok"]);
    await ping(defaultChat);
  } catch (e) {
    fatal = explain(e, name, `${defaultChat.model} or ${ai.embeddingModel}`, fix);
  }
  if (serverOpenai && serverOpenai !== defaultChat) {
    try {
      await ping(serverOpenai);
    } catch (e) {
      serverOpenaiUsable = false;
      warning =
        "The server's OpenAI key is not used (users can still add their own): " +
        explain(e, "OpenAI", serverOpenai.model, "Run `sh scripts/use-openai.sh` to enter a working key, or `sh scripts/use-openai.sh off` to remove it.");
    }
  }
  return { fatal, warning };
}

/**
 * What to tell a user whose answer failed, and a log line without secrets.
 * OpenAI failures are usually fixable by the user (credit, key, wait), so
 * say how instead of "something went wrong".
 */
export function describeChatFailure(e: unknown, chat: ChatTarget): { message: string; log: string } {
  const generic = "Something went wrong while answering. Try again.";
  if (!(e instanceof OpenAI.APIError)) return { message: generic, log: String(e instanceof Error ? e.stack : e) };
  // OpenAI's messages can echo part of the key; never log or show them raw.
  const log = `${chat.choice} ${chat.model}: HTTP ${e.status ?? "-"} ${e.type ?? ""} ${(e.message ?? "").replace(/sk-[\w*-]+/g, "sk-<redacted>")}`;
  if (chat.choice !== "openai") {
    if (e instanceof OpenAI.APIConnectionTimeoutError)
      return {
        message:
          "The local AI took too long to answer. It runs on this computer's processor, which can be slow. Try again, switch to OpenAI at the top of the page, or see the README to make it faster.",
        log,
      };
    if (e instanceof OpenAI.APIConnectionError)
      return { message: "The local AI isn't reachable. Check that Ollama is running, then try again.", log };
    return { message: generic, log };
  }
  const orLocal = "or switch to Local AI at the top of the page.";
  if (e instanceof OpenAI.RateLimitError && (e.code === "insufficient_quota" || /quota|credit|billing/i.test(e.message)))
    return { message: `Your OpenAI account has no credit left. Add credit at platform.openai.com/settings/organization/billing, ${orLocal}`, log };
  if (e instanceof OpenAI.AuthenticationError)
    return { message: `OpenAI no longer accepts your API key. Replace it (Key at the top of the page), ${orLocal}`, log };
  if (e instanceof OpenAI.RateLimitError)
    return { message: `OpenAI is limiting requests for your key right now. Wait a minute and try again, ${orLocal}`, log };
  if (e instanceof OpenAI.NotFoundError || e instanceof OpenAI.PermissionDeniedError)
    return { message: `Your OpenAI key can't use ${chat.model}. Check the key's permissions at platform.openai.com, ${orLocal}`, log };
  return { message: `OpenAI didn't answer. Try again in a moment, ${orLocal}`, log };
}

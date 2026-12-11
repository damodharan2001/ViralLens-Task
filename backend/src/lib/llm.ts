import OpenAI from "openai";
import { ai, EMBEDDING_DIM } from "../config.js";
import { pool } from "../db/index.js";

/** Ollama (default) or OpenAI, per LLM_PROVIDER; both speak the OpenAI API. */
export const llm = new OpenAI({
  baseURL: ai.baseURL,
  apiKey: ai.apiKey,
  timeout: 120_000,
  maxRetries: 2,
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

/**
 * One tiny embedding and one 1-token chat call, so a wrong key, an account
 * without credit or a missing model shows up at startup as a sentence saying
 * what to do, not as a failed upload later. Returns that sentence, or null.
 */
export async function checkAiProvider(): Promise<string | null> {
  const name = ai.provider === "openai" ? "OpenAI" : "Ollama";
  const fix =
    ai.provider === "openai"
      ? "Run `sh scripts/use-openai.sh` to enter a working key, or `sh scripts/use-openai.sh off` to go back to the local models."
      : "Check that Ollama is running and the models are pulled (see README).";
  try {
    await embed(["ok"]);
    await llm.chat.completions.create({ model: ai.chatModel, max_tokens: 1, messages: [{ role: "user", content: "ok" }] });
    return null;
  } catch (e) {
    if (e instanceof OpenAI.AuthenticationError) return `${name} rejected the API key. ${fix}`;
    if (e instanceof OpenAI.RateLimitError && /quota|billing/i.test(e.message))
      return `The ${name} account has no credit left (insufficient quota). Add billing, or ${fix}`;
    if (e instanceof OpenAI.NotFoundError || e instanceof OpenAI.PermissionDeniedError)
      return `Model ${ai.chatModel} or ${ai.embeddingModel} is not available on ${name} with this key. ${fix}`;
    if (e instanceof OpenAI.APIConnectionError) return `Could not reach ${ai.baseURL}. ${fix}`;
    return `${name} check failed: ${e instanceof Error ? e.message : String(e)}. ${fix}`;
  }
}

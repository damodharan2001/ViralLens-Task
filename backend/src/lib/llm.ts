import OpenAI from "openai";
import { config, EMBEDDING_DIM } from "../config.js";
import { pool } from "../db/index.js";

/** Any OpenAI-compatible server; by default the local Ollama container. */
export const llm = new OpenAI({
  baseURL: config.LLM_BASE_URL,
  apiKey: config.LLM_API_KEY,
  timeout: 120_000,
  maxRetries: 2,
});

// nomic-embed-text is trained with task prefixes; without them retrieval
// quality drops noticeably. Other models get the text as-is.
const usesNomicPrefixes = config.EMBEDDING_MODEL.includes("nomic");
const docPrefix = usesNomicPrefixes ? "search_document: " : "";
const queryPrefix = usesNomicPrefixes ? "search_query: " : "";

const BATCH = 32;

async function embed(inputs: string[], onProgress?: (done: number, total: number) => void): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < inputs.length; i += BATCH) {
    const res = await llm.embeddings.create({
      model: config.EMBEDDING_MODEL,
      input: inputs.slice(i, i + BATCH),
    });
    // Keep input order even if the server reorders.
    const batch = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    for (const v of batch) {
      if (v.length !== EMBEDDING_DIM) {
        throw new Error(
          `Embedding model ${config.EMBEDDING_MODEL} returned ${v.length} dimensions, ` +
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
      [config.EMBEDDING_MODEL, vec, SAME_SPACE_MAX_DISTANCE],
    );
    if (rows[0]) return rows[0].id;
    const ins = await pool.query<{ id: number }>(
      "INSERT INTO embedding_spaces (model, probe) VALUES ($1, $2::vector) RETURNING id",
      [config.EMBEDDING_MODEL, vec],
    );
    console.log(`new embedding space ${ins.rows[0].id} (${config.EMBEDDING_MODEL} @ ${config.LLM_BASE_URL})`);
    return ins.rows[0].id;
  })().catch((e) => {
    spacePromise = null;
    throw e;
  });
  return spacePromise;
}

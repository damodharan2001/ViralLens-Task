import OpenAI from "openai";
import { config, EMBEDDING_DIM } from "../config.js";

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

async function embed(inputs: string[]): Promise<number[][]> {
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
  }
  return out;
}

export const embedDocuments = (texts: string[]) => embed(texts.map((t) => docPrefix + t));
export const embedQuery = async (text: string) => (await embed([queryPrefix + text]))[0];

/** pgvector literal: '[0.1,0.2,...]' */
export const toVector = (v: number[]) => `[${v.join(",")}]`;

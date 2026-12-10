import { z } from "zod";

const bool = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");

const Env = z.object({
  DATABASE_URL: z.string().url(),
  // Optional: if unset, one is generated on first start and stored in the
  // database (see lib/auth.ts), so `docker compose up` needs no setup.
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 chars").optional(),

  // Any OpenAI-compatible API. Default: the local Ollama container (free,
  // open-source models, no key). Point at another provider by changing these.
  LLM_BASE_URL: z.string().url().default("http://ollama:11434/v1"),
  LLM_API_KEY: z.string().default("ollama"), // Ollama ignores it
  // qwen2.5:3b with num_ctx 8192 (created by the compose "models" step, or
  // see README for native Ollama). Ollama's OpenAI-compatible API can't set
  // the context per request, and the default (2-4K) silently truncates.
  CHAT_MODEL: z.string().default("qwen2.5-8k"),
  EMBEDDING_MODEL: z.string().default("nomic-embed-text"),
  // Loose pre-filter: chunks farther than this from the question are never
  // shown to the model (see chat/answer.ts). For nomic-embed-text.
  RELEVANCE_MAX_DISTANCE: z.coerce.number().default(0.45),

  FRONTEND_ORIGIN: z.string().default("http://localhost:3000"),
  PORT: z.coerce.number().default(4000),
  UPLOAD_MAX_MB: z.coerce.number().default(25),
  NODE_ENV: z.string().default("development"),
  // Set to "true" when the app is served over https (a deployment).
  COOKIE_SECURE: bool,
  // Set to "true" only when running behind a reverse proxy.
  TRUST_PROXY: bool,
});

export const config = Env.parse(process.env);

/**
 * Must match vector(N) in schema.sql and the embedding model's output size
 * (nomic-embed-text: 768). Changing the model means re-embedding everything.
 */
export const EMBEDDING_DIM = 768;

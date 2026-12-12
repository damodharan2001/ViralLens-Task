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

  // Which AI runs the app. "ollama" (default): local open-source models, free,
  // documents never leave the machine. "openai": OpenAI's hosted models, needs
  // OPENAI_API_KEY (set it with `sh scripts/use-openai.sh`), and sends
  // document text to OpenAI.
  LLM_PROVIDER: z.enum(["ollama", "openai"]).default("ollama"),

  // Ollama, or any OpenAI-compatible server. Default: the local Ollama container.
  LLM_BASE_URL: z.string().url().default("http://ollama:11434/v1"),
  LLM_API_KEY: z.string().default("ollama"), // Ollama ignores it
  // qwen2.5:3b with num_ctx 8192 (created by the compose "models" step, or
  // see README for native Ollama). Ollama's OpenAI-compatible API can't set
  // the context per request, and the default (2-4K) silently truncates.
  CHAT_MODEL: z.string().default("qwen2.5-8k"),
  EMBEDDING_MODEL: z.string().default("nomic-embed-text"),
  // How long to wait for the local model before giving up. Inside Docker it
  // runs on the CPU only, where a slow or busy machine needed over 2 minutes
  // just to read a question's passages; 120s turned those into failures.
  LLM_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),

  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  OPENAI_CHAT_MODEL: z.string().default("gpt-4o-mini"),
  // Asked for EMBEDDING_DIM dimensions so the database schema stays the same.
  OPENAI_EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),

  // Loose pre-filter: chunks farther than this from the question are never
  // shown to the model (see chat/answer.ts). Distances differ by embedding
  // model, so the default depends on the provider (see `ai` below).
  RELEVANCE_MAX_DISTANCE: z.coerce.number().optional(),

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

if (config.LLM_PROVIDER === "openai" && !config.OPENAI_API_KEY?.trim()) {
  throw new Error("LLM_PROVIDER is openai but OPENAI_API_KEY is not set. Run `sh scripts/use-openai.sh` to add your key.");
}

/** The AI settings in effect, after picking the provider. */
export const ai =
  config.LLM_PROVIDER === "openai"
    ? {
        provider: "openai" as const,
        baseURL: config.OPENAI_BASE_URL,
        apiKey: config.OPENAI_API_KEY!.trim(),
        chatModel: config.OPENAI_CHAT_MODEL,
        embeddingModel: config.OPENAI_EMBEDDING_MODEL,
        // text-embedding-3 models can return fewer dimensions on request.
        embeddingDimensions: EMBEDDING_DIM as number | undefined,
        // text-embedding-3 puts related text farther apart than nomic does
        // (relevant passages often sit at 0.4-0.6). Loose on purpose: the
        // answer checks in chat/answer.ts are the real safety net (ai-log #7).
        relevanceMaxDistance: config.RELEVANCE_MAX_DISTANCE ?? 0.7,
      }
    : {
        provider: "ollama" as const,
        baseURL: config.LLM_BASE_URL,
        apiKey: config.LLM_API_KEY,
        chatModel: config.CHAT_MODEL,
        embeddingModel: config.EMBEDDING_MODEL,
        embeddingDimensions: undefined as number | undefined,
        relevanceMaxDistance: config.RELEVANCE_MAX_DISTANCE ?? 0.45,
      };

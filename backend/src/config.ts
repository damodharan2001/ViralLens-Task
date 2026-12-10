import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 chars"),
  OPENAI_API_KEY: z.string().min(1),
  CHAT_MODEL: z.string().default("gpt-4o-mini"),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  FRONTEND_ORIGIN: z.string().default("http://localhost:3000"),
  PORT: z.coerce.number().default(4000),
  UPLOAD_MAX_MB: z.coerce.number().default(25),
  NODE_ENV: z.string().default("development"),
});

export const config = Env.parse(process.env);

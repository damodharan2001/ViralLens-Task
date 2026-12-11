import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { ai, config } from "./config.js";
import { checkAiProvider } from "./lib/llm.js";
import { migrate } from "./db/index.js";
import { authRouter } from "./routes/auth.js";
import { initSessionSecret } from "./lib/auth.js";
import { documentsRouter } from "./routes/documents.js";
import { conversationsRouter } from "./routes/conversations.js";
import { failInterruptedJobs, reindexStaleDocuments } from "./ingest/pipeline.js";
import { resumePendingSummaries } from "./ingest/summarize.js";

const app = express();
// Only trust X-Forwarded-For behind a real proxy; otherwise clients could
// spoof it to dodge the login rate limit.
if (config.TRUST_PROXY) app.set("trust proxy", 1);
app.use(cors({ origin: config.FRONTEND_ORIGIN, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  // Which AI answers, so the UI can say so (and warn that OpenAI sees documents).
  res.json({ ok: true, ai: { provider: ai.provider, chatModel: ai.chatModel } });
});
app.use("/api/auth", authRouter);
app.use("/api/documents", documentsRouter);
app.use("/api/conversations", conversationsRouter);

app.use(
  (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  },
);

await migrate();
await initSessionSecret();
await failInterruptedJobs();
const aiProblem = await checkAiProvider();
if (aiProblem && ai.provider === "openai") {
  // Nothing works without a usable key; stop with the reason instead of
  // failing every upload and question.
  console.error(`\nCannot start: ${aiProblem}\n`);
  process.exit(1);
}
// Local models may still be loading; warn and carry on.
if (aiProblem) console.warn(`warning: ${aiProblem}`);
console.log(`AI: ${ai.provider} (chat ${ai.chatModel}, embeddings ${ai.embeddingModel})`);
app.listen(config.PORT, () => {
  console.log(`backend listening on :${config.PORT}`);
});
// In the background: a changed model server makes old vectors incomparable.
reindexStaleDocuments()
  .then(resumePendingSummaries)
  .catch((e) => console.error("startup maintenance failed (will retry on next start):", e));

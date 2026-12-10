import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { config } from "./config.js";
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
  res.json({ ok: true });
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
app.listen(config.PORT, () => {
  console.log(`backend listening on :${config.PORT}`);
});
// In the background: a changed model server makes old vectors incomparable.
reindexStaleDocuments()
  .then(resumePendingSummaries)
  .catch((e) => console.error("startup maintenance failed (will retry on next start):", e));

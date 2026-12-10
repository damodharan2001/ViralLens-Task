import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { config } from "./config.js";
import { migrate } from "./db/index.js";
import { authRouter } from "./routes/auth.js";
import { documentsRouter } from "./routes/documents.js";
import { failInterruptedJobs } from "./ingest/pipeline.js";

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

app.use(
  (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  },
);

await migrate();
await failInterruptedJobs();
app.listen(config.PORT, () => {
  console.log(`backend listening on :${config.PORT}`);
});

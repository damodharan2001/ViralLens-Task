import { createHash } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { pool, tx } from "../db/index.js";
import { detectKind, PARSER_VERSION, SUPPORTED_TYPES } from "../ingest/parse.js";
import { dropQueuedJobs, enqueue } from "../ingest/pipeline.js";
import { currentEmbeddingSpace } from "../lib/llm.js";
import { requireAuth, userIdOf } from "../middleware/requireAuth.js";

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

// Memory storage: the file is never written to disk.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.UPLOAD_MAX_MB * 1024 * 1024, files: 1 },
});

function receiveFile(req: Request, res: Response, next: NextFunction) {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: `File is too large. The limit is ${config.UPLOAD_MAX_MB} MB.` });
      return;
    }
    if (err) return next(err);
    next();
  });
}

const UploadFields = z.object({
  /** Upload as a new version of this document. */
  documentId: z.string().uuid().optional(),
  /** Skip the same-name check and create a separate document. */
  asNew: z.enum(["true", "false"]).optional(),
});

const titleFrom = (filename: string) => filename.replace(/\.[^.]+$/, "").trim() || filename;

documentsRouter.post("/", receiveFile, async (req, res) => {
  const userId = userIdOf(req);
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "Choose a file to upload." });
    return;
  }
  const fields = UploadFields.safeParse(req.body);
  if (!fields.success) {
    res.status(400).json({ error: "Invalid upload request." });
    return;
  }
  // Browsers send filenames as latin1 in multipart; recover UTF-8 names.
  const filename = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 255);
  const kind = detectKind(file.buffer, filename);
  if (!kind) {
    res.status(415).json({ error: "Unsupported file. Upload a PDF, Word (.docx), .txt or .md file." });
    return;
  }
  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const { documentId, asNew } = fields.data;

  // Same name as an existing document? Ask before creating a duplicate,
  // since answers would then come from both the old and new copies.
  if (!documentId && asNew !== "true") {
    const { rows } = await pool.query<{ id: string; title: string }>(
      `SELECT d.id, d.title FROM documents d
       WHERE d.user_id = $1 AND lower(d.title) = lower($2) LIMIT 1`,
      [userId, titleFrom(filename)],
    );
    if (rows[0]) {
      res.status(409).json({
        code: "possible_new_version",
        error: `You already have a document called "${rows[0].title}". Is this a newer version of it?`,
        existingDocument: rows[0],
      });
      return;
    }
  }

  const result = await tx(async (c) => {
    let docId = documentId;
    let title: string;
    if (docId) {
      // Ownership check: a document id from another user is "not found".
      const { rows } = await c.query<{ title: string }>(
        "SELECT title FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE",
        [docId, userId],
      );
      if (!rows[0]) return { status: 404 as const, body: { error: "Document not found." } };
      title = rows[0].title;

      const { rows: cur } = await c.query<{ sha256: string; status: string; parser_version: number }>(
        `SELECT sha256, status, parser_version FROM document_versions
         WHERE document_id = $1 AND (is_current OR status = 'processing')`,
        [docId],
      );
      if (cur.some((v) => v.status === "processing")) {
        return {
          status: 409 as const,
          body: { error: "A new version of this document is still processing. Wait for it to finish." },
        };
      }
      // Identical file: skip, unless the parser has improved since it was read.
      if (cur.some((v) => v.sha256 === sha256 && v.parser_version >= PARSER_VERSION)) {
        return { status: 200 as const, body: { unchanged: true, documentId: docId } };
      }
    } else {
      title = titleFrom(filename);
      const { rows } = await c.query<{ id: string }>(
        "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
        [userId, title],
      );
      docId = rows[0].id;
    }

    const { rows } = await c.query<{ id: string; version: number }>(
      `INSERT INTO document_versions (document_id, user_id, version, filename, mime_type, size_bytes, sha256, stage)
       VALUES ($1, $2,
         (SELECT COALESCE(MAX(version), 0) + 1 FROM document_versions WHERE document_id = $1),
         $3, $4, $5, $6, 'queued')
       RETURNING id, version`,
      [docId, userId, filename, SUPPORTED_TYPES[kind], file.size, sha256],
    );
    return {
      status: 202 as const,
      body: { documentId: docId, versionId: rows[0].id, version: rows[0].version },
      job: { versionId: rows[0].id, documentId: docId, userId, title, kind, file: file.buffer },
    };
  });

  if ("job" in result && result.job) enqueue(result.job);
  res.status(result.status).json(result.body);
});

type DocRow = {
  id: string;
  title: string;
  created_at: string;
  versions: {
    id: string;
    version: number;
    filename: string;
    status: "processing" | "ready" | "failed";
    error: string | null;
    is_current: boolean;
    page_count: number | null;
    size_bytes: number;
    created_at: string;
    /** Waiting to be re-embedded for the current model server; not searchable yet. */
    reindexing: boolean;
    summary: string | null;
    summary_status: "pending" | "ready" | "ready_partial" | "failed" | null;
    suggested_questions: string[];
    warnings: { code: string; excerpt: string }[];
    stage: "queued" | "reading" | "indexing" | "finishing" | null;
    progress: { done?: number; total?: number };
    chunk_count: number | null;
    table_count: number | null;
  }[];
};

const LIST_SQL = `
  SELECT d.id, d.title, d.created_at,
    COALESCE(json_agg(json_build_object(
      'id', v.id, 'version', v.version, 'filename', v.filename, 'status', v.status,
      'error', v.error, 'is_current', v.is_current, 'page_count', v.page_count,
      'size_bytes', v.size_bytes, 'created_at', v.created_at,
      'reindexing', v.status = 'ready' AND v.embedding_space_id IS DISTINCT FROM $2,
      'summary', v.summary, 'summary_status', v.summary_status,
      'suggested_questions', COALESCE(v.suggested_questions, '[]'::jsonb), 'warnings', v.warnings,
      'stage', v.stage, 'progress', v.progress, 'chunk_count', v.chunk_count, 'table_count', v.table_count
    ) ORDER BY v.version DESC) FILTER (WHERE v.id IS NOT NULL), '[]') AS versions
  FROM documents d
  LEFT JOIN document_versions v ON v.document_id = d.id
  WHERE d.user_id = $1 %EXTRA%
  GROUP BY d.id
  ORDER BY d.created_at DESC`;

/** Current embedding space, or null if the model server is unreachable. */
const spaceOrNull = () => currentEmbeddingSpace().catch(() => null);

documentsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query<DocRow>(LIST_SQL.replace("%EXTRA%", ""), [userIdOf(req), await spaceOrNull()]);
  res.json({ documents: rows });
});

documentsRouter.get("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  const { rows } = await pool.query<DocRow>(LIST_SQL.replace("%EXTRA%", "AND d.id = $3"), [
    userIdOf(req),
    await spaceOrNull(),
    id.data,
  ]);
  if (!rows[0]) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  res.json({ document: rows[0] });
});

export const REDACTED_ANSWER = "This answer was removed because a document it was based on has been deleted.";

/**
 * Delete a document and everything derived from it, in one transaction:
 * every version, chunk and embedding (ON DELETE CASCADE), and the text of
 * any chat answer that cited it. An answer like "the allowance is 55 EUR"
 * is the document's content; keeping it would mean the delete didn't
 * really happen. The user's own questions are kept.
 *
 * A version still processing is dropped too: its job finds the document
 * gone and stores nothing (see ingest/pipeline.ts).
 */
documentsRouter.delete("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  const result = await tx(async (c) => {
    const { rowCount } = await c.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [id.data, userId]);
    if (!rowCount) return null;
    const redacted = await c.query(
      `UPDATE messages SET content = $3, citations = '[]', status = 'source_deleted'
       WHERE user_id = $1 AND role = 'assistant'
         AND citations @> jsonb_build_array(jsonb_build_object('documentId', $2::text))`,
      [userId, id.data, REDACTED_ANSWER],
    );
    return { redactedAnswers: redacted.rowCount ?? 0 };
  });
  if (!result) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  dropQueuedJobs(id.data);
  res.json({ deleted: true, ...result });
});

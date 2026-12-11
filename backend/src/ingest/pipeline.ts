import { pool, tx } from "../db/index.js";
import { currentEmbeddingSpace, embedDocuments, toVector } from "../lib/llm.js";
import { chunkDocument, embedTextFor } from "./chunk.js";
import { type FileKind, parseDocument, PARSER_VERSION } from "./parse.js";
import { UserFacingError } from "./types.js";
import { summarizeVersion } from "./summarize.js";
import { findWarnings } from "./warnings.js";

export type Job = {
  versionId: string;
  documentId: string;
  userId: string;
  title: string;
  kind: FileKind;
  /** The upload, held in memory only. It is never written to disk. */
  file: Buffer;
};

// In-process queue, one job at a time: the local model is the bottleneck,
// and running embeddings in parallel on CPU just makes every job slower.
// Trade-off: a restart loses queued jobs (see failInterruptedJobs).
const queue: Job[] = [];
let running = false;

/** Drop queued (not yet running) jobs for a deleted document, freeing the file from memory now. */
export function dropQueuedJobs(documentId: string): void {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].documentId === documentId) queue.splice(i, 1);
  }
}

export function enqueue(job: Job): void {
  queue.push(job);
  void drain();
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      await processJob(job);
    }
  } finally {
    running = false;
  }
}

/**
 * Record what step a version is on, for the UI. Throttled: a 300-page PDF
 * shouldn't mean 300 writes. Stage changes are always written.
 */
function progressReporter(versionId: string) {
  let lastStage = "";
  let lastWrite = 0;
  return (stage: "reading" | "indexing" | "finishing", done?: number, total?: number) => {
    const now = Date.now();
    if (stage === lastStage && now - lastWrite < 500 && done !== total) return;
    lastStage = stage;
    lastWrite = now;
    void pool
      .query("UPDATE document_versions SET stage = $2, progress = $3 WHERE id = $1 AND status = 'processing'", [
        versionId,
        stage,
        JSON.stringify(done === undefined ? {} : { done, total }),
      ])
      .catch(() => {}); // progress is cosmetic; never fail the job over it
  };
}

export async function processJob(job: Job): Promise<void> {
  const started = Date.now();
  const report = progressReporter(job.versionId);
  try {
    report("reading");
    const parsed = await parseDocument(job.file, job.kind, (done, total) => report("reading", done, total));
    const chunks = chunkDocument(parsed, job.title);
    if (!chunks.length) throw new UserFacingError("No readable text was found in this file.");
    const tableCount = parsed.pages.reduce((n, p) => n + p.blocks.filter((b) => b.kind === "table").length, 0);
    const warnings = findWarnings(chunks.map((c) => c.content).join("\n\n"));
    const spaceId = await currentEmbeddingSpace();
    report("indexing", 0, chunks.length);
    const vectors = await embedDocuments(
      chunks.map((c) => c.embedText),
      (done, total) => report("indexing", done, total),
    );
    report("finishing");

    const outcome = await tx(async (c) => {
      // Serialise version switches per document.
      const doc = await c.query("SELECT 1 FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [
        job.documentId,
        job.userId,
      ]);
      const ver = await c.query<{ version: number }>(
        "SELECT version FROM document_versions WHERE id = $1 AND user_id = $2",
        [job.versionId, job.userId],
      );
      // Deleted while we were processing: drop the work, store nothing.
      if (!doc.rowCount || !ver.rowCount) return "deleted";

      // A newer version already went live while this one was processing.
      const newer = await c.query(
        "SELECT 1 FROM document_versions WHERE document_id = $1 AND is_current AND version > $2",
        [job.documentId, ver.rows[0].version],
      );
      if (newer.rowCount) {
        await c.query("DELETE FROM document_versions WHERE id = $1", [job.versionId]);
        return "superseded";
      }

      // Bulk insert chunks with one statement per batch.
      const BATCH = 100;
      for (let i = 0; i < chunks.length; i += BATCH) {
        const slice = chunks.slice(i, i + BATCH);
        const params: unknown[] = [];
        const values = slice.map((ch, j) => {
          params.push(
            job.userId,
            job.documentId,
            job.versionId,
            ch.index,
            ch.pageStart,
            ch.pageEnd,
            ch.content,
            toVector(vectors[i + j]),
          );
          const b = j * 8;
          return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8}::vector)`;
        });
        await c.query(
          `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, content, embedding)
           VALUES ${values.join(",")}`,
          params,
        );
      }

      // Switch versions: delete the old one(s) entirely (their chunks go with
      // them via ON DELETE CASCADE), then make this one current. Old versions
      // can't leak into answers because they no longer exist.
      await c.query("DELETE FROM document_versions WHERE document_id = $1 AND id <> $2 AND status <> 'processing'", [
        job.documentId,
        job.versionId,
      ]);
      await c.query(
        `UPDATE document_versions
         SET status = 'ready', is_current = true, page_count = $2, error = NULL, embedding_space_id = $3,
             warnings = $4, summary_status = 'pending', stage = NULL, progress = '{}',
             chunk_count = $5, table_count = $6, parser_version = $7
         WHERE id = $1`,
        [job.versionId, parsed.pageCount, spaceId, JSON.stringify(warnings), chunks.length, tableCount, PARSER_VERSION],
      );
      return "ready";
    });

    console.log(
      `ingest ${job.versionId}: ${outcome}, ${chunks.length} chunks in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    // After it's searchable, so the overview never delays the first question.
    if (outcome === "ready") await summarizeVersion(job.versionId);
  } catch (e) {
    const message =
      e instanceof UserFacingError ? e.message : "Processing failed because of a problem on our side. Try uploading again.";
    if (!(e instanceof UserFacingError)) console.error(`ingest ${job.versionId} failed:`, e);
    await pool.query("UPDATE document_versions SET status = 'failed', error = $2 WHERE id = $1", [
      job.versionId,
      message,
    ]);
  }
}

/**
 * Re-embed every ready document whose vectors came from a different
 * embedding space (e.g. the model server was upgraded or swapped). Until a
 * document is re-embedded, search skips it rather than comparing vectors
 * that don't mean the same thing. Uses the stored chunk text, so the
 * original file isn't needed.
 */
export async function reindexStaleDocuments(): Promise<void> {
  const spaceId = await currentEmbeddingSpace();
  const { rows: stale } = await pool.query<{ id: string; document_id: string; title: string }>(
    `SELECT v.id, v.document_id, d.title FROM document_versions v
     JOIN documents d ON d.id = v.document_id
     WHERE v.status = 'ready' AND v.embedding_space_id IS DISTINCT FROM $1`,
    [spaceId],
  );
  if (!stale.length) return;
  console.log(`re-indexing ${stale.length} document version(s) for embedding space ${spaceId}`);

  for (const v of stale) {
    const { rows: chunks } = await pool.query<{ id: string; content: string }>(
      "SELECT id, content FROM chunks WHERE version_id = $1 ORDER BY chunk_index",
      [v.id],
    );
    const vectors = await embedDocuments(chunks.map((c) => embedTextFor(v.title, c.content)));
    await tx(async (c) => {
      // Skip if deleted or replaced meanwhile.
      const still = await c.query("SELECT 1 FROM document_versions WHERE id = $1 AND status = 'ready' FOR UPDATE", [v.id]);
      if (!still.rowCount) return;
      for (let i = 0; i < chunks.length; i++) {
        await c.query("UPDATE chunks SET embedding = $2::vector WHERE id = $1", [chunks[i].id, toVector(vectors[i])]);
      }
      await c.query("UPDATE document_versions SET embedding_space_id = $2 WHERE id = $1", [v.id, spaceId]);
    });
  }
  console.log("re-indexing done");
}

/**
 * On startup: jobs that were running when the server stopped can't resume
 * (the file was only in memory), so mark them failed with a clear message.
 */
export async function failInterruptedJobs(): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE document_versions SET status = 'failed',
       error = 'Processing was interrupted by a server restart. Upload the file again.'
     WHERE status = 'processing'`,
  );
  if (rowCount) console.log(`marked ${rowCount} interrupted upload(s) as failed`);
}

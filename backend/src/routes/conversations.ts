import { Router, type Response } from "express";
import { z } from "zod";
import { pool } from "../db/index.js";
import { chatTargetFor, describeChatFailure } from "../lib/llm.js";
import { answerQuestion, type Citation, type HistoryTurn } from "../chat/answer.js";
import type { RetrievedChunk } from "../chat/retrieve.js";
import { requireAuth, userIdOf } from "../middleware/requireAuth.js";

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);

const Id = z.string().uuid();

/** A citation as the client sees it: live text, or why it's gone. */
type ResolvedCitation = Citation & {
  content: string | null;
  /** null = available. */
  missing: null | "deleted" | "replaced";
};

/** The conversation if it belongs to this user, else null. */
async function ownedConversation(userId: string, id: string) {
  if (!Id.safeParse(id).success) return null;
  const { rows } = await pool.query<{ id: string; title: string }>(
    "SELECT id, title FROM conversations WHERE id = $1 AND user_id = $2",
    [id, userId],
  );
  return rows[0] ?? null;
}

/**
 * Look up cited chunks now, not when the answer was written. A deleted or
 * replaced document's text is gone from the database, so old answers show
 * "source deleted" instead of keeping a copy of it.
 */
async function resolveCitations(userId: string, citations: Citation[]): Promise<ResolvedCitation[]> {
  if (!citations.length) return [];
  const { rows: chunks } = await pool.query<{ id: string; content: string }>(
    "SELECT id, content FROM chunks WHERE user_id = $1 AND id = ANY($2::uuid[])",
    [userId, citations.map((c) => c.chunkId)],
  );
  const { rows: docs } = await pool.query<{ id: string }>(
    "SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])",
    [userId, citations.map((c) => c.documentId)],
  );
  const text = new Map(chunks.map((c) => [c.id, c.content]));
  const liveDocs = new Set(docs.map((d) => d.id));
  return citations.map((c) => ({
    ...c,
    content: text.get(c.chunkId) ?? null,
    missing: text.has(c.chunkId) ? null : liveDocs.has(c.documentId) ? "replaced" : "deleted",
  }));
}

conversationsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.title, c.created_at, max(m.created_at) AS last_message_at
     FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
     WHERE c.user_id = $1
     GROUP BY c.id
     ORDER BY COALESCE(max(m.created_at), c.created_at) DESC`,
    [userIdOf(req)],
  );
  res.json({ conversations: rows });
});

conversationsRouter.post("/", async (req, res) => {
  const { rows } = await pool.query(
    "INSERT INTO conversations (user_id) VALUES ($1) RETURNING id, title, created_at",
    [userIdOf(req)],
  );
  res.status(201).json({ conversation: rows[0] });
});

conversationsRouter.get("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const conv = await ownedConversation(userId, req.params.id);
  if (!conv) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  const { rows } = await pool.query<{
    id: string;
    role: "user" | "assistant";
    content: string;
    citations: Citation[];
    status: string | null;
    created_at: string;
  }>(
    `SELECT id, role, content, citations, status, created_at FROM messages
     WHERE conversation_id = $1 ORDER BY created_at, role DESC`,
    [conv.id],
  );
  const messages = await Promise.all(
    rows.map(async (m) => ({ ...m, citations: await resolveCitations(userId, m.citations) })),
  );
  res.json({ conversation: conv, messages });
});

conversationsRouter.delete("/:id", async (req, res) => {
  const conv = await ownedConversation(userIdOf(req), req.params.id);
  if (!conv) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  await pool.query("DELETE FROM conversations WHERE id = $1", [conv.id]);
  res.status(204).end();
});

const Ask = z.object({
  content: z.string().trim().min(1, "Type a question.").max(2000, "Questions are limited to 2,000 characters."),
  /** Limit the search to these documents (must be the user's own). */
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

function sse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const passageFor = (c: RetrievedChunk, n: number) => ({
  n,
  chunkId: c.id,
  documentId: c.documentId,
  title: c.title,
  version: c.version,
  pageStart: c.pageStart,
  pageEnd: c.pageEnd,
  content: c.content,
  missing: null,
});

conversationsRouter.post("/:id/messages", async (req, res) => {
  const userId = userIdOf(req);
  const conv = await ownedConversation(userId, req.params.id);
  if (!conv) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  const parsed = Ask.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  const { content: question, documentIds } = parsed.data;

  // Earlier turns, for follow-up questions. Only answered turns: a refusal
  // in the history nudges the model to refuse again.
  const { rows: prior } = await pool.query<HistoryTurn & { status: string | null }>(
    `SELECT role, content, status FROM messages WHERE conversation_id = $1
     ORDER BY created_at DESC, role LIMIT 8`,
    [conv.id],
  );
  const history: HistoryTurn[] = [];
  const ordered = prior.reverse();
  for (let i = 0; i < ordered.length; i++) {
    const m = ordered[i];
    const next = ordered[i + 1];
    if (m.role === "user" && next?.role === "assistant" && next.status === "answered") {
      history.push({ role: "user", content: m.content }, { role: "assistant", content: next.content });
    }
  }

  await pool.query("INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'user', $3)", [
    conv.id,
    userId,
    question,
  ]);
  if (conv.title === "New chat") {
    const title = question.length > 60 ? question.slice(0, 57).trimEnd() + "…" : question;
    await pool.query("UPDATE conversations SET title = $2 WHERE id = $1", [conv.id, title]);
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  // Stop generating if the user navigates away.
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  const chat = await chatTargetFor(userId);
  try {
    const result = await answerQuestion(
      userId,
      question,
      history,
      {
        onSources: (chunks) => sse(res, "sources", chunks.map((c, i) => passageFor(c, i + 1))),
        onToken: (text) => sse(res, "token", { text }),
        onReset: () => sse(res, "reset", {}),
      },
      { documentIds, signal: abort.signal, chat },
    );
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO messages (conversation_id, user_id, role, content, citations, status)
       VALUES ($1, $2, 'assistant', $3, $4, $5) RETURNING id`,
      [conv.id, userId, result.content, JSON.stringify(result.citations), result.status],
    );
    sse(res, "done", {
      messageId: rows[0].id,
      status: result.status,
      content: result.content,
      citations: result.citations.map((c, i) => passageFor(result.passages[i], c.n)),
    });
  } catch (e) {
    if (!abort.signal.aborted) {
      const failure = describeChatFailure(e, chat);
      console.error("answer failed:", failure.log);
      sse(res, "error", { error: failure.message });
    }
  } finally {
    res.end();
  }
});

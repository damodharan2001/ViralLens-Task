export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** The full error body, for responses that carry more than a message. */
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** fetch wrapper: sends the session cookie and turns error bodies into ApiError. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status, body);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export type User = { id: string; email: string };

/** Which AI writes this user's answers, and which ones the server offers. */
export type AiSettings = {
  choice: "local" | "openai";
  /** ready: false means OpenAI needs the user's own key first. */
  options: { id: "local" | "openai"; label: string; model: string; ready: boolean }[];
  /** e.g. "sk-…a1b2" when the user saved their own key; the key itself is never sent back. */
  keyHint: string | null;
};

export type DocVersion = {
  id: string;
  version: number;
  filename: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  is_current: boolean;
  page_count: number | null;
  size_bytes: number;
  created_at: string;
  reindexing: boolean;
  summary: string | null;
  summary_status: "pending" | "ready" | "ready_partial" | "failed" | null;
  suggested_questions: string[];
  warnings: { code: string; excerpt: string }[];
  /** While processing: which step it's on. */
  stage: "queued" | "reading" | "indexing" | "finishing" | null;
  progress: { done?: number; total?: number };
  chunk_count: number | null;
  table_count: number | null;
};

export type Doc = {
  id: string;
  title: string;
  created_at: string;
  /** Newest first. */
  versions: DocVersion[];
};

export type UploadResult =
  | { documentId: string; versionId: string; version: number }
  | { unchanged: true; documentId: string };

export type Passage = {
  n: number;
  chunkId: string;
  documentId: string;
  title: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  /** null when the source document was deleted or replaced. */
  content: string | null;
  missing: null | "deleted" | "replaced";
};

export type AnswerStatus = "answered" | "not_found" | "unverified" | "source_deleted";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Passage[];
  status: AnswerStatus | null;
  created_at: string;
};

export type Conversation = { id: string; title: string; created_at: string; last_message_at: string | null };

type StreamHandlers = {
  onSources(passages: Passage[]): void;
  onToken(text: string): void;
  onReset(): void;
  onDone(result: { messageId: string; status: AnswerStatus; content: string; citations: Passage[] }): void;
  onError(message: string): void;
};

/** POST a question and read the server-sent events it streams back. */
export async function askQuestion(
  conversationId: string,
  content: string,
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_URL}/api/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    handlers.onError(body.error ?? `Request failed (${res.status})`);
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      const data = /^data: (.*)$/m.exec(frame)?.[1];
      if (!event || data === undefined) continue;
      const payload = JSON.parse(data);
      if (event === "sources") handlers.onSources(payload);
      else if (event === "token") handlers.onToken(payload.text);
      else if (event === "reset") handlers.onReset();
      else if (event === "done") handlers.onDone(payload);
      else if (event === "error") handlers.onError(payload.error);
    }
  }
}

/** Cross-component signals (documents panel <-> chat). */
export const events = {
  /** A document was deleted: answers based on it may have been removed. */
  documentsChanged: () => window.dispatchEvent(new Event("docs:changed")),
  /** Ask this question in the chat (from a suggested question). */
  ask: (question: string) => window.dispatchEvent(new CustomEvent("chat:ask", { detail: question })),
};

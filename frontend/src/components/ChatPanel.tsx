"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  askQuestion,
  type AnswerStatus,
  type ChatMessage,
  type Conversation,
  type Passage,
} from "@/lib/api";
import { PassageText } from "./PassageText";

type Streaming = { question: string; sources: Passage[]; text: string };

export function ChatPanel() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Passage | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(async () => {
    const { conversations } = await api<{ conversations: Conversation[] }>("/api/conversations");
    setConversations(conversations);
    return conversations;
  }, []);

  const openConversation = useCallback(async (id: string) => {
    setActiveId(id);
    setOpen(null);
    setError(null);
    const { messages } = await api<{ messages: ChatMessage[] }>(`/api/conversations/${id}`);
    setMessages(messages);
  }, []);

  useEffect(() => {
    loadConversations()
      .then((cs) => (cs[0] ? openConversation(cs[0].id) : undefined))
      .catch(() => setError("Couldn't load your chats."));
  }, [loadConversations, openConversation]);

  // Keep the latest send/openConversation reachable from window listeners.
  const sendRef = useRef(send);
  sendRef.current = send;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  useEffect(() => {
    // A deleted document may have removed answers in the open chat.
    const onDocsChanged = () => {
      if (activeIdRef.current) void openConversation(activeIdRef.current);
    };
    const onAsk = (e: Event) => void sendRef.current((e as CustomEvent<string>).detail);
    window.addEventListener("docs:changed", onDocsChanged);
    window.addEventListener("chat:ask", onAsk);
    return () => {
      window.removeEventListener("docs:changed", onDocsChanged);
      window.removeEventListener("chat:ask", onAsk);
    };
  }, [openConversation]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming?.text, streaming?.sources.length]);

  function newChat() {
    abortRef.current?.abort();
    setActiveId(null);
    setMessages([]);
    setOpen(null);
    setError(null);
  }

  async function send(text?: string) {
    const question = (text ?? input).trim();
    if (!question || streaming) return;
    setError(null);
    if (text === undefined) setInput("");

    let convId = activeId;
    if (!convId) {
      try {
        const { conversation } = await api<{ conversation: Conversation }>("/api/conversations", { method: "POST" });
        convId = conversation.id;
        setActiveId(convId);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Couldn't start a chat.");
        setInput(question);
        return;
      }
    }

    const userMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      content: question,
      citations: [],
      status: null,
      created_at: new Date().toISOString(),
    };
    setMessages((m) => [...m, userMsg]);
    setStreaming({ question, sources: [], text: "" });

    const abort = new AbortController();
    abortRef.current = abort;
    try {
      await askQuestion(
        convId,
        question,
        {
          onSources: (sources) => setStreaming((s) => s && { ...s, sources }),
          onToken: (t) => setStreaming((s) => s && { ...s, text: s.text + t }),
          onReset: () => setStreaming((s) => s && { ...s, text: "" }),
          onDone: (r) => {
            setMessages((m) => [
              ...m,
              {
                id: r.messageId,
                role: "assistant",
                content: r.content,
                citations: r.citations,
                status: r.status,
                created_at: new Date().toISOString(),
              },
            ]);
            setStreaming(null);
          },
          onError: (msg) => {
            setError(msg);
            setStreaming(null);
          },
        },
        abort.signal,
      );
    } catch {
      if (!abort.signal.aborted) setError("Lost the connection while answering. Try again.");
    } finally {
      setStreaming(null);
      void loadConversations();
    }
  }

  return (
    // min-w-0: without it this flex item can't shrink below its content and
    // the whole page overflows sideways on narrower windows.
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-zinc-200 bg-white px-4 py-2">
          <select
            aria-label="Chat"
            value={activeId ?? ""}
            onChange={(e) => (e.target.value ? void openConversation(e.target.value) : newChat())}
            className="min-w-0 flex-1 truncate rounded-md border border-zinc-300 px-2 py-1 text-sm"
          >
            <option value="">New chat</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <button onClick={newChat} className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-50">
            New chat
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-2xl space-y-6">
            {!messages.length && !streaming && (
              <div className="pt-16 text-center text-zinc-500">
                <p className="text-base font-medium text-zinc-700">Ask a question about your documents</p>
                <p className="mt-1 text-sm">
                  Answers come only from your documents, with a link to every source. If the answer isn&apos;t in
                  them, you&apos;ll be told so.
                </p>
              </div>
            )}

            {messages.map((m) =>
              m.role === "user" ? (
                <UserBubble key={m.id} text={m.content} />
              ) : (
                <AssistantMessage
                  key={m.id}
                  status={m.status ?? "answered"}
                  text={m.content}
                  citations={m.citations}
                  onOpen={setOpen}
                />
              ),
            )}

            {streaming && (
              <div className="space-y-2">
                <p className="text-xs text-zinc-500">
                  {streaming.sources.length
                    ? `Reading ${streaming.sources.length} passage${streaming.sources.length > 1 ? "s" : ""} from ${[
                        ...new Set(streaming.sources.map((s) => s.title)),
                      ].join(", ")}…`
                    : "Searching your documents…"}
                </p>
                {streaming.text && (
                  <AnswerText text={streaming.text} citations={streaming.sources} onOpen={setOpen} />
                )}
              </div>
            )}

            {error && (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="border-t border-zinc-200 bg-white p-4"
        >
          <div className="mx-auto flex max-w-2xl items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={2}
              maxLength={2000}
              placeholder="Ask about your documents…"
              className="flex-1 resize-none rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
            />
            {streaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="rounded-md border border-zinc-300 px-4 py-2 text-sm"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
              >
                Ask
              </button>
            )}
          </div>
        </form>
      </div>

      {open && <SourceDrawer passage={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-zinc-900 px-4 py-2 text-sm text-white">{text}</p>
    </div>
  );
}

function AssistantMessage({
  status,
  text,
  citations,
  onOpen,
}: {
  status: AnswerStatus;
  text: string;
  citations: Passage[];
  onOpen(p: Passage): void;
}) {
  if (status === "source_deleted") {
    return <p className="rounded-lg border border-dashed border-zinc-300 px-4 py-3 text-sm italic text-zinc-500">{text}</p>;
  }
  if (status === "not_found") {
    return <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700">{text}</p>;
  }
  if (status === "unverified") {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm">
        <p className="text-amber-900">{text}</p>
        <SourceList citations={citations} onOpen={onOpen} />
      </div>
    );
  }
  const outdated = citations.some((c) => c.missing === "replaced");
  return (
    <div>
      {outdated && (
        <p className="mb-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">
          This answer used a version of the document that has since been replaced. Ask again for an answer from the
          current version.
        </p>
      )}
      <div className={outdated ? "opacity-60" : undefined}>
        <AnswerText text={text} citations={citations} onOpen={onOpen} />
      </div>
      <SourceList citations={citations} onOpen={onOpen} />
    </div>
  );
}

/** Answer text with each [n] turned into a button that opens that source. */
function AnswerText({ text, citations, onOpen }: { text: string; citations: Passage[]; onOpen(p: Passage): void }) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  const parts = text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g);
  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-900">
      {parts.map((part, i) => {
        const m = /^\[(\d+(?:\s*,\s*\d+)*)\]$/.exec(part);
        if (!m) return <span key={i}>{part}</span>;
        return (
          <span key={i}>
            {m[1].split(",").map((s) => {
              const n = Number(s.trim());
              const c = byN.get(n);
              return (
                <button
                  key={n}
                  onClick={() => c && onOpen(c)}
                  disabled={!c}
                  title={c ? sourceLabel(c) : undefined}
                  className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-blue-100 px-1 align-text-top text-[11px] font-semibold text-blue-800 hover:bg-blue-200 disabled:bg-zinc-100 disabled:text-zinc-400"
                >
                  {n}
                </button>
              );
            })}
          </span>
        );
      })}
    </p>
  );
}

function SourceList({ citations, onOpen }: { citations: Passage[]; onOpen(p: Passage): void }) {
  if (!citations.length) return null;
  return (
    <ul className="mt-3 space-y-1">
      {citations.map((c) => (
        <li key={`${c.n}-${c.chunkId}`}>
          {c.missing ? (
            <span className="text-xs text-zinc-400">
              [{c.n}] {c.title}: {c.missing === "deleted" ? "source deleted" : "replaced by a newer version"}
            </span>
          ) : (
            <button onClick={() => onOpen(c)} className="text-left text-xs text-blue-800 hover:underline">
              [{c.n}] {sourceLabel(c)}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function SourceDrawer({ passage, onClose }: { passage: Passage; onClose(): void }) {
  return (
    // Overlay on narrow screens (no room beside the chat); side panel on wide ones.
    <aside className="fixed inset-y-0 right-0 z-20 flex w-full max-w-md flex-col border-l border-zinc-200 bg-white shadow-xl lg:static lg:z-auto lg:w-[28rem] lg:max-w-none lg:shrink-0 lg:shadow-none">
      <div className="flex items-start justify-between gap-2 border-b border-zinc-200 px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-zinc-900">{passage.title}</p>
          <p className="text-xs text-zinc-500">{sourceLabel(passage, false)}</p>
        </div>
        <button onClick={onClose} aria-label="Close source" className="text-zinc-500 hover:text-zinc-900">
          ✕
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {passage.content ? (
          <PassageText text={passage.content} />
        ) : (
          <p className="text-sm text-zinc-500">
            {passage.missing === "deleted"
              ? "This document was deleted, so its text is no longer available."
              : "This document was replaced by a newer version, so this passage is no longer available."}
          </p>
        )}
      </div>
    </aside>
  );
}

function sourceLabel(c: Passage, withTitle = true): string {
  const pages =
    c.pageStart === null ? null : c.pageStart === c.pageEnd ? `page ${c.pageStart}` : `pages ${c.pageStart}–${c.pageEnd}`;
  return [withTitle ? c.title : null, `v${c.version}`, pages].filter(Boolean).join(" · ");
}

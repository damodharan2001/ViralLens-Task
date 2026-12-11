"use client";

import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  askQuestion,
  type AnswerStatus,
  type ChatMessage,
  type Conversation,
  type Doc,
  type Passage,
} from "@/lib/api";
import { PassageText } from "./PassageText";
import {
  IconArrowUp,
  IconCheck,
  IconCopy,
  IconFile,
  IconLayers,
  IconQuote,
  IconRefresh,
  IconSend,
  IconStop,
  IconUpload,
  IconWarning,
  IconX,
  LogoMark,
  Spinner,
} from "./Icons";
import type { ChatsState } from "@/lib/useChats";
import { currentVersion, isSearchable, type DocumentsState } from "@/lib/useDocuments";

type Streaming = { question: string; sources: Passage[]; text: string };

export function ChatPanel({ documents, chats }: { documents: DocumentsState; chats: ChatsState }) {
  const { docs, justReady, dismissReady } = documents;
  const { activeId, messages, setMessages, setActiveId } = chats;
  const searchable = (docs ?? []).filter(isSearchable);
  const processing = (docs ?? []).filter(
    (d) => !isSearchable(d) && d.versions[0]?.status === "processing",
  );
  const canAsk = searchable.length > 0;
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Passage | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Switching chats (sidebar) closes the open source and stops any answer,
  // except when the switch is send() creating the chat for this very answer.
  const startedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeId !== null && activeId === startedIdRef.current) return;
    abortRef.current?.abort();
    setOpen(null);
    setError(null);
  }, [activeId]);

  // Keep the latest send/open reachable from window listeners.
  const sendRef = useRef(send);
  sendRef.current = send;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const openChat = chats.open;

  useEffect(() => {
    // A deleted document may have removed answers in the open chat.
    const onDocsChanged = () => {
      if (activeIdRef.current) void openChat(activeIdRef.current);
    };
    const onAsk = (e: Event) => void sendRef.current((e as CustomEvent<string>).detail);
    window.addEventListener("docs:changed", onDocsChanged);
    window.addEventListener("chat:ask", onAsk);
    return () => {
      window.removeEventListener("docs:changed", onDocsChanged);
      window.removeEventListener("chat:ask", onAsk);
    };
  }, [openChat]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming?.text, streaming?.sources.length]);

  // Grow the question box with its text, up to about six lines.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  async function send(text?: string) {
    const question = (text ?? input).trim();
    if (!question || streaming || !canAsk) return;
    setError(null);
    if (text === undefined) setInput("");
    dismissReady();

    let convId = activeId;
    if (!convId) {
      try {
        const { conversation } = await api<{ conversation: Conversation }>("/api/conversations", { method: "POST" });
        convId = conversation.id;
        startedIdRef.current = convId;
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
      void chats.reload();
    }
  }

  // "Ask again" re-sends the question this answer replied to. Hidden while
  // another answer is streaming, or when the documents can't be searched.
  function askAgainFor(i: number): (() => void) | undefined {
    const q = messages.slice(0, i).reverse().find((m) => m.role === "user")?.content;
    if (!q || streaming || !canAsk) return undefined;
    return () => void send(q);
  }

  const empty = !messages.length && !streaming;
  return (
    // min-w-0: without it this flex item can't shrink below its content and
    // the whole page overflows sideways on narrower windows.
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="scroll-thin flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl space-y-8 px-5 py-10 sm:px-8">
            {justReady.length > 0 && (
              <ReadyBanner docs={justReady} onAsk={(q) => void send(q)} onDismiss={dismissReady} />
            )}

            {empty && !justReady.length && (
              <EmptyState docs={docs} searchable={searchable} processing={processing} onAsk={(q) => void send(q)} />
            )}

            {messages.map((m, i) =>
              m.role === "user" ? (
                <UserBubble key={m.id} text={m.content} />
              ) : (
                <AssistantMessage
                  key={m.id}
                  status={m.status ?? "answered"}
                  text={m.content}
                  citations={m.citations}
                  onOpen={setOpen}
                  onAskAgain={askAgainFor(i)}
                />
              ),
            )}

            {streaming && (
              <AssistantShell>
                <p className="flex items-center gap-2 text-xs text-stone-500">
                  <Spinner className="h-3.5 w-3.5 text-stone-400" />
                  {streaming.sources.length
                    ? `Reading ${streaming.sources.length} passage${streaming.sources.length > 1 ? "s" : ""} from ${[
                        ...new Set(streaming.sources.map((s) => s.title)),
                      ].join(", ")}…`
                    : "Searching your documents…"}
                </p>
                {streaming.text && (
                  <div className="mt-2">
                    <AnswerText text={streaming.text} citations={streaming.sources} onOpen={setOpen} />
                  </div>
                )}
              </AssistantShell>
            )}

            {(error ?? chats.loadError) && (
              <p role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                <IconWarning className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error ?? chats.loadError}</span>
              </p>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        <div className="shrink-0 px-5 pb-5 sm:px-8">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="mx-auto max-w-3xl"
          >
            <div
              className={`flex items-end gap-2 rounded-2xl border bg-white p-2 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_16px_rgba(0,0,0,0.04)] transition focus-within:border-stone-400 ${
                canAsk ? "border-stone-300" : "border-stone-200 bg-stone-50 shadow-none"
              }`}
            >
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={1}
                maxLength={2000}
                disabled={!canAsk}
                aria-label="Your question"
                placeholder={
                  canAsk
                    ? "Ask a question about your documents…"
                    : processing.length
                      ? "You can ask as soon as your document is ready…"
                      : "Upload a document to start asking questions"
                }
                className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-[15px] leading-6 text-stone-900 outline-none placeholder:text-stone-400 disabled:cursor-not-allowed"
              />
              {streaming ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-stone-900 text-white transition hover:bg-stone-700"
                  aria-label="Stop answering"
                  title="Stop"
                >
                  <IconStop className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim() || !canAsk}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-stone-900 text-white transition hover:bg-stone-700 disabled:bg-stone-200 disabled:text-stone-400"
                  aria-label="Ask"
                  title="Ask (Enter)"
                >
                  <IconArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="mt-2 flex items-center justify-between gap-4 px-1">
              <StatusLine docs={docs} searchable={searchable} processing={processing} />
              <p className="hidden shrink-0 text-[11px] text-stone-400 sm:block">
                <kbd className="font-sans">Enter</kbd> to ask · <kbd className="font-sans">Shift + Enter</kbd> for a new line
              </p>
            </div>
          </form>
        </div>
      </div>

      {open && <SourceDrawer passage={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Assistant turn: the app's mark beside the answer, set like a document. */
function AssistantShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-3 animate-fade-up">
      <LogoMark className="mt-1 h-7 w-7 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Your question: a grey bubble on the right, like a message you sent. */
function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end animate-fade-up">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-stone-100 px-4 py-2.5 text-[15px] leading-7 text-stone-900">
        {text}
      </p>
    </div>
  );
}

function AssistantMessage({
  status,
  text,
  citations,
  onOpen,
  onAskAgain,
}: {
  status: AnswerStatus;
  text: string;
  citations: Passage[];
  onOpen(p: Passage): void;
  onAskAgain?: () => void;
}) {
  if (status === "source_deleted") {
    return (
      <AssistantShell>
        <p className="rounded-xl border border-dashed border-stone-300 px-4 py-3 text-sm italic text-stone-500">{text}</p>
      </AssistantShell>
    );
  }
  if (status === "not_found") {
    return (
      <AssistantShell>
        <div className="rounded-lg bg-stone-100 px-4 py-3 text-sm text-stone-700">
          <p className="font-medium text-stone-900">Not in your documents</p>
          <p className="mt-0.5 text-stone-600">{text}</p>
        </div>
      </AssistantShell>
    );
  }
  if (status === "unverified") {
    return (
      <AssistantShell>
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
          <p className="flex gap-2 text-amber-950">
            <IconWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            {text}
          </p>
        </div>
        <SourceList citations={citations} onOpen={onOpen} />
        <Actions onAskAgain={onAskAgain} />
      </AssistantShell>
    );
  }
  const outdated = citations.some((c) => c.missing === "replaced");
  return (
    <AssistantShell>
      {outdated && (
        <p className="mb-3 flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-inset ring-amber-200">
          <IconWarning className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          This answer used a version of the document that has since been replaced. Ask again for an answer from the
          current version.
        </p>
      )}
      <div className={outdated ? "opacity-60" : undefined}>
        <AnswerText text={text} citations={citations} onOpen={onOpen} />
      </div>
      <SourceList citations={citations} onOpen={onOpen} />
      <Actions copyText={plainAnswer(text)} onAskAgain={onAskAgain} />
    </AssistantShell>
  );
}

/** The answer without its [n] markers, for copying elsewhere. */
function plainAnswer(text: string): string {
  return text.replace(/\s?\[\d+(?:\s*,\s*\d+)*\]/g, "").trim();
}

function Actions({ copyText, onAskAgain }: { copyText?: string; onAskAgain?: () => void }) {
  const [copied, setCopied] = useState(false);
  if (!copyText && !onAskAgain) return null;
  const btn =
    "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-stone-500 transition hover:bg-stone-100 hover:text-stone-900";
  return (
    <div className="-ml-2 mt-3 flex items-center gap-1">
      {copyText && (
        <button
          className={btn}
          onClick={() => {
            void navigator.clipboard?.writeText(copyText).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      )}
      {onAskAgain && (
        <button className={btn} onClick={onAskAgain}>
          <IconRefresh className="h-3.5 w-3.5" />
          Ask again
        </button>
      )}
    </div>
  );
}

/** Answer text with each [n] turned into a button that opens that source. */
function AnswerText({ text, citations, onOpen }: { text: string; citations: Passage[]; onOpen(p: Passage): void }) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  const parts = text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g);
  return (
    <p className="whitespace-pre-wrap font-serif text-[17px] leading-8 text-stone-800">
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
                  className="mx-px align-super text-[11px] font-sans font-semibold text-stone-500 underline decoration-stone-300 underline-offset-2 transition hover:text-stone-900 hover:decoration-stone-900 disabled:no-underline disabled:text-stone-300"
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

/** Sources as small cards under the answer; each opens its exact passage. */
function SourceList({ citations, onOpen }: { citations: Passage[]; onOpen(p: Passage): void }) {
  if (!citations.length) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {citations.map((c) =>
        c.missing ? (
          <span
            key={`${c.n}-${c.chunkId}`}
            className="flex max-w-full items-center gap-2 rounded-lg border border-dashed border-stone-200 px-2.5 py-1.5 text-xs text-stone-400"
          >
            <span className="font-semibold">{c.n}</span>
            <span className="truncate">
              {c.title}: {c.missing === "deleted" ? "source deleted" : "replaced by a newer version"}
            </span>
          </span>
        ) : (
          <button
            key={`${c.n}-${c.chunkId}`}
            onClick={() => onOpen(c)}
            title="Show the exact passage"
            className="group flex max-w-full items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-left text-xs transition hover:border-stone-300 hover:bg-stone-50"
          >
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-stone-100 text-[11px] font-semibold text-stone-600 group-hover:bg-stone-900 group-hover:text-white">
              {c.n}
            </span>
            <IconFile className="h-3.5 w-3.5 shrink-0 text-stone-400" />
            <span className="truncate font-medium text-stone-700 group-hover:text-stone-900">{c.title}</span>
            <span className="shrink-0 text-stone-400">{sourceLabel(c, false)}</span>
          </button>
        ),
      )}
    </div>
  );
}

function SourceDrawer({ passage, onClose }: { passage: Passage; onClose(): void }) {
  return (
    // Overlay below xl (beside the sidebar it would squeeze the chat to ~320px); side panel on wide screens.
    <aside className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-stone-200 bg-white shadow-2xl animate-fade-up xl:static xl:z-auto xl:w-[26rem] xl:max-w-none xl:shrink-0 xl:shadow-none">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-stone-200 px-4">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-stone-200 text-xs font-semibold text-stone-700">
          {passage.n}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-stone-900">{passage.title}</p>
          <p className="text-xs text-stone-500">{sourceLabel(passage, false)}</p>
        </div>
        <button onClick={onClose} aria-label="Close source" className="rounded-md p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900">
          <IconX className="h-4 w-4" />
        </button>
      </div>
      <p className="border-b border-stone-100 bg-sidebar px-4 py-2 text-[11px] text-stone-500">
        The exact passage the answer was based on.
      </p>
      <div className="scroll-thin flex-1 overflow-y-auto p-6">
        {passage.content ? (
          <PassageText text={passage.content} />
        ) : (
          <p className="text-sm text-stone-500">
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

/** One line above the question box: what you can ask about right now. */
function StatusLine({ docs, searchable, processing }: { docs: Doc[] | null; searchable: Doc[]; processing: Doc[] }) {
  if (docs === null) return null;
  let text: React.ReactNode;
  let tone: string;
  if (searchable.length) {
    const names = searchable.map((d) => d.title);
    tone = "text-stone-500";
    text = (
      <>
        <span aria-hidden className="mr-1 inline-block h-1.5 w-1.5 -translate-y-px rounded-full bg-emerald-500" />
        Answers come only from{" "}
        {names.length <= 2 ? (
          <strong className="font-medium text-stone-700">{names.join(" and ")}</strong>
        ) : (
          <strong className="font-medium text-stone-700">your {names.length} documents</strong>
        )}
        {processing.length > 0 && <span className="text-stone-700"> · {processing.length} more processing</span>}
      </>
    );
  } else if (processing.length) {
    tone = "text-stone-800";
    text = (
      <>
        <span aria-hidden className="mr-1 inline-block h-1.5 w-1.5 -translate-y-px animate-pulse rounded-full bg-stone-600" />
        Processing{" "}
        <strong>{processing.map((d) => d.title).join(", ")}</strong>. You can ask as soon as it&apos;s ready.
      </>
    );
  } else {
    tone = "text-stone-500";
    text = docs.length
      ? "None of your documents could be processed. Upload another file to start."
      : "No documents yet. Upload one to start.";
  }
  return (
    <p className={`min-w-0 truncate text-[11px] ${tone}`} aria-live="polite">
      {text}
    </p>
  );
}

function EmptyState({
  docs,
  searchable,
  processing,
  onAsk,
}: {
  docs: Doc[] | null;
  searchable: Doc[];
  processing: Doc[];
  onAsk(q: string): void;
}) {
  if (docs === null) return null;
  const starters = searchable
    .flatMap((d) => (currentVersion(d)?.suggested_questions ?? []).slice(0, 2))
    .slice(0, 4);
  const [icon, title, body] = searchable.length
    ? ([IconQuote, "Ask anything about your documents", "Answers come only from your documents, each with a link to the exact passage. If the answer isn't there, you'll be told."] as const)
    : processing.length
      ? ([IconLayers, "Getting your document ready…", "Follow the progress in the sidebar. You can ask as soon as it says Ready to ask."] as const)
      : ([IconUpload, "Start by uploading a document", "PDF, Word, text or Markdown. Then ask questions about it in plain language."] as const);
  const Icon = icon;
  return (
    <div className="flex flex-col items-center pt-10 text-center animate-fade-up sm:pt-16">
      <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-stone-200 text-stone-600">
        <Icon className="h-6 w-6" />
      </span>
      <h2 className="mt-5 font-serif text-2xl text-stone-900">{title}</h2>
      <p className="mt-2 max-w-md text-sm leading-6 text-stone-500">{body}</p>
      {starters.length > 0 && (
        <div className="mt-8 w-full max-w-xl">
          <p className="mb-2 text-xs font-medium text-stone-500">Try asking</p>
          <Starters questions={starters} onAsk={onAsk} />
        </div>
      )}
    </div>
  );
}

function ReadyBanner({ docs, onAsk, onDismiss }: { docs: Doc[]; onAsk(q: string): void; onDismiss(): void }) {
  const questions = docs.flatMap((d) => currentVersion(d)?.suggested_questions ?? []).slice(0, 4);
  const stillChecking = docs.some((d) => currentVersion(d)?.summary_status === "pending");
  return (
    <div role="status" className="rounded-xl border border-stone-200 bg-white p-4 animate-fade-up">
      <div className="flex items-start gap-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
          <IconCheck className="h-4 w-4" />
        </span>
        <p className="flex-1 pt-1 text-sm font-medium text-stone-900">
          {docs.map((d) => d.title).join(", ")} {docs.length === 1 ? "is" : "are"} ready. Ask anything below.
        </p>
        <button onClick={onDismiss} aria-label="Dismiss" className="rounded-md p-1 text-stone-500 hover:bg-stone-100">
          <IconX className="h-4 w-4" />
        </button>
      </div>
      {questions.length > 0 ? (
        <div className="mt-3 pl-10">
          <Starters questions={questions} onAsk={onAsk} />
        </div>
      ) : stillChecking ? (
        <p className="mt-2 flex items-center gap-1.5 pl-10 text-xs text-emerald-800">
          <Spinner className="h-3 w-3" /> Finding example questions it can answer…
        </p>
      ) : null}
    </div>
  );
}

function Starters({ questions, onAsk }: { questions: string[]; onAsk(q: string): void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {questions.map((q) => (
        <button
          key={q}
          onClick={() => onAsk(q)}
          className="group flex items-start gap-2 rounded-lg border border-stone-200 bg-white px-3.5 py-3 text-left text-sm text-stone-700 transition hover:bg-stone-50 hover:text-stone-900"
        >
          <span className="flex-1">{q}</span>
          <IconSend className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-300 transition group-hover:text-stone-500" />
        </button>
      ))}
    </div>
  );
}

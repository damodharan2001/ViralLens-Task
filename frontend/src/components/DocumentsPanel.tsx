"use client";

import { useRef, useState } from "react";
import { api, ApiError, events, type Doc, type DocVersion, type UploadResult } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.txt,.md";

type Pending = { file: File; existing: { id: string; title: string } };

export function DocumentsPanel({ docs, loadError, reload }: { docs: Doc[] | null; loadError: string | null; reload(): Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const load = reload;

  async function upload(file: File, opts: { documentId?: string; asNew?: boolean } = {}) {
    setError(null);
    setNotice(null);
    setUploading(true);
    const form = new FormData();
    form.append("file", file);
    if (opts.documentId) form.append("documentId", opts.documentId);
    if (opts.asNew) form.append("asNew", "true");
    try {
      const res = await api<UploadResult>("/api/documents", { method: "POST", body: form });
      if ("unchanged" in res) setNotice(`"${file.name}" is identical to the current version. Nothing changed.`);
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.body.code === "possible_new_version") {
        setPending({ file, existing: e.body.existingDocument as Pending["existing"] });
      } else {
        setError(e instanceof ApiError ? e.message : "Upload failed. Try again.");
      }
    } finally {
      setUploading(false);
    }
  }

  function onFiles(files: FileList | null) {
    const file = files?.[0];
    if (file) void upload(file);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <section className="flex h-full flex-col">
      <div className="border-b border-zinc-200 p-4">
        <h2 className="mb-3 text-sm font-semibold text-zinc-900">Your documents</h2>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            onFiles(e.dataTransfer.files);
          }}
          className={`rounded-lg border-2 border-dashed p-4 text-center text-sm transition ${
            dragging ? "border-zinc-900 bg-zinc-100" : "border-zinc-300"
          }`}
        >
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {uploading ? "Uploading…" : "Upload a file"}
          </button>
          <p className="mt-2 text-xs text-zinc-500">or drop it here. PDF, Word, .txt or .md</p>
          <input ref={inputRef} type="file" accept={ACCEPT} className="hidden" onChange={(e) => onFiles(e.target.files)} />
        </div>

        {pending && (
          <div role="dialog" className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
            <p className="text-amber-900">
              You already have <strong>{pending.existing.title}</strong>. Is <strong>{pending.file.name}</strong> a newer
              version of it?
            </p>
            <p className="mt-1 text-xs text-amber-800">
              A new version replaces the old one: answers will only use the new file.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                className="rounded bg-zinc-900 px-2.5 py-1 text-white"
                onClick={() => {
                  const p = pending;
                  setPending(null);
                  void upload(p.file, { documentId: p.existing.id });
                }}
              >
                Yes, replace it
              </button>
              <button
                className="rounded border border-zinc-300 bg-white px-2.5 py-1"
                onClick={() => {
                  const p = pending;
                  setPending(null);
                  void upload(p.file, { asNew: true });
                }}
              >
                No, keep both
              </button>
              <button className="px-2.5 py-1 text-zinc-600 underline" onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {(error ?? loadError) && (
          <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error ?? loadError}
          </p>
        )}
        {notice && <p className="mt-3 rounded-md bg-zinc-100 px-3 py-2 text-sm text-zinc-700">{notice}</p>}
      </div>

      <ul className="flex-1 divide-y divide-zinc-100 overflow-y-auto">
        {docs === null && <li className="p-4 text-sm text-zinc-500">Loading…</li>}
        {docs?.length === 0 && (
          <li className="p-4 text-sm text-zinc-500">No documents yet. Upload one to start asking questions.</li>
        )}
        {docs?.map((d) => <DocumentRow key={d.id} doc={d} onDeleted={load} />)}
      </ul>
    </section>
  );
}

function DocumentRow({ doc, onDeleted }: { doc: Doc; onDeleted(): void }) {
  const current = doc.versions.find((v) => v.is_current);
  const latest = doc.versions[0];
  const newerProcessing = latest && latest.status === "processing" && latest !== current;
  const latestFailed = latest && latest.status === "failed";
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const warnings = current?.warnings ?? [];

  async function remove() {
    setDeleting(true);
    setError(null);
    try {
      await api(`/api/documents/${doc.id}`, { method: "DELETE" });
      onDeleted();
      events.documentsChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't delete. Try again.");
      setDeleting(false);
    }
  }

  return (
    <li className="p-4">
      <button
        onClick={() => setExpanded((x) => !x)}
        aria-expanded={expanded}
        className="flex w-full items-start justify-between gap-2 text-left"
      >
        <span className="truncate text-sm font-medium text-zinc-900" title={doc.title}>
          <span className="mr-1 inline-block w-3 text-zinc-400">{expanded ? "▾" : "▸"}</span>
          {doc.title}
        </span>
        {current && <span className="shrink-0 text-xs text-zinc-500">v{current.version}</span>}
      </button>
      <p className="mt-0.5 pl-4 text-xs text-zinc-500">
        {(current ?? latest) ? `${(current ?? latest).filename} · ${formatSize((current ?? latest).size_bytes)}` : null}
      </p>

      {latest?.status === "processing" && (
        <ProcessingSteps version={latest} replacing={newerProcessing && current ? current.version : null} />
      )}
      {latestFailed && (
        <Badge tone="red">
          {current ? `v${latest.version} couldn't be processed: ` : "Couldn't process this file: "}
          {latest.error}
          {current ? ` Answers still use v${current.version}.` : ""}
        </Badge>
      )}
      {current?.reindexing && (
        <Badge tone="blue">Re-indexing for the current AI model. Searchable again in a moment.</Badge>
      )}
      {current && current.status === "ready" && !current.reindexing && <ReadyLine version={current} />}
      {warnings.length > 0 && (
        <Badge tone="amber">Contains text addressed to an AI. Expand to see it.</Badge>
      )}

      {expanded && (
        <div className="mt-3 space-y-3 pl-4 text-xs">
          {current && <Overview version={current} />}

          {warnings.map((w, i) => (
            <div key={i} className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">
              <p className="font-medium">Text addressed to an AI</p>
              <p className="mt-1">
                This document contains what looks like instructions to an AI assistant. They&apos;re treated as plain
                text and never followed, but you may want to check who wrote this:
              </p>
              <p className="mt-1 rounded bg-white/60 p-1.5 font-mono text-[11px] break-words">{w.excerpt}</p>
            </div>
          ))}

          {confirming ? (
            <div className="rounded border border-red-200 bg-red-50 p-2 text-red-900">
              <p>
                Delete <strong>{doc.title}</strong>? This removes all its versions, its text, and any chat answers
                based on it. This can&apos;t be undone.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={remove}
                  disabled={deleting}
                  className="rounded bg-red-700 px-2.5 py-1 font-medium text-white disabled:opacity-50"
                >
                  {deleting ? "Deleting…" : "Delete permanently"}
                </button>
                <button onClick={() => setConfirming(false)} className="px-2 py-1 underline">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirming(true)} className="text-red-700 underline">
              Delete document
            </button>
          )}
          {error && <p className="text-red-700">{error}</p>}
        </div>
      )}
    </li>
  );
}

const STEPS = ["Read pages", "Index for search", "Ready to ask"] as const;

/** Step-by-step progress for a version that's being processed. */
function ProcessingSteps({ version, replacing }: { version: DocVersion; replacing: number | null }) {
  const { stage, progress } = version;
  const step = stage === "indexing" || stage === "finishing" ? 1 : 0;
  const done = progress.done ?? 0;
  const total = progress.total ?? 0;
  const pct =
    stage === "finishing" ? 100 : total ? Math.round((done / total) * 100) : stage === "queued" || !stage ? 0 : 5;
  const detail =
    stage === "queued" || !stage
      ? "Waiting to start…"
      : stage === "reading"
        ? total
          ? `Reading page ${done} of ${total}…`
          : "Reading the file…"
        : stage === "indexing"
          ? total
            ? `Indexing section ${done} of ${total}…`
            : "Indexing…"
          : "Saving…";

  return (
    <div className="mt-2 rounded-md border border-blue-100 bg-blue-50/60 p-2" aria-live="polite">
      <ol className="flex items-center gap-1 text-[11px]">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-1">
            <span
              className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                i < step
                  ? "bg-blue-600 text-white"
                  : i === step
                    ? "border-2 border-blue-600 text-blue-700"
                    : "border border-zinc-300 text-zinc-400"
              }`}
            >
              {i < step ? "✓" : i + 1}
            </span>
            <span className={i === step ? "font-medium text-blue-900" : i < step ? "text-blue-800" : "text-zinc-400"}>
              {label}
            </span>
            {i < STEPS.length - 1 && <span className="mx-0.5 text-zinc-300">›</span>}
          </li>
        ))}
      </ol>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-blue-100">
        <div className="h-full rounded-full bg-blue-600 transition-all duration-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-[11px] text-blue-900">{detail}</p>
      {replacing !== null && (
        <p className="mt-1 text-[11px] text-blue-800">
          This is v{version.version}. Answers keep using v{replacing} until it&apos;s ready.
        </p>
      )}
    </div>
  );
}

/** The "you can ask now" state, with what was found in the file. */
function ReadyLine({ version }: { version: DocVersion }) {
  const facts = [
    version.page_count ? `${version.page_count} page${version.page_count === 1 ? "" : "s"}` : null,
    version.chunk_count ? `${version.chunk_count} section${version.chunk_count === 1 ? "" : "s"}` : null,
    version.table_count ? `${version.table_count} table${version.table_count === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return (
    <div className="mt-2 rounded-md bg-emerald-50 px-2 py-1.5 text-xs text-emerald-900">
      <p className="font-medium">✓ Ready to ask</p>
      {facts.length > 0 && <p className="text-emerald-800">Read {facts.join(" · ")}</p>}
      {(version.summary_status === "pending" || version.summary_status === null) && (
        <p className="text-emerald-700">
          {version.summary ? "Finding example questions… (you can ask now)" : "Writing an overview… (you can ask now)"}
        </p>
      )}
    </div>
  );
}

function Overview({ version }: { version: Doc["versions"][number] }) {
  const pending = version.summary_status === "pending" || (version.status === "ready" && version.summary_status === null);
  if (pending && !version.summary) {
    return <p className="text-zinc-500">Writing an overview…</p>;
  }
  if (!pending && (version.summary_status === "failed" || !version.summary)) {
    return <p className="text-zinc-500">No overview available. You can still ask questions about it.</p>;
  }
  return (
    <div className="space-y-2">
      <div>
        <p className="font-medium text-zinc-700">
          AI overview{version.summary_status === "ready_partial" ? " (from parts of the document)" : ""}
        </p>
        <p className="mt-0.5 leading-relaxed text-zinc-700">{version.summary}</p>
      </div>
      {pending && <p className="text-zinc-500">Finding questions it can answer…</p>}
      {!pending && version.suggested_questions.length > 0 && (
        <div>
          <p className="font-medium text-zinc-700">Questions it can answer</p>
          <ul className="mt-1 space-y-1">
            {version.suggested_questions.map((q) => (
              <li key={q}>
                <button onClick={() => events.ask(q)} className="text-left text-blue-800 hover:underline">
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Badge({ tone, children }: { tone: "blue" | "red" | "green" | "amber"; children: React.ReactNode }) {
  const cls = {
    amber: "bg-amber-50 text-amber-900",
    blue: "bg-blue-50 text-blue-800",
    red: "bg-red-50 text-red-800",
    green: "bg-emerald-50 text-emerald-800",
  }[tone];
  return <p className={`mt-2 rounded px-2 py-1 text-xs ${cls}`}>{children}</p>;
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, events, type Doc, type DocVersion, type UploadResult } from "@/lib/api";
import { IconCheck, IconChevron, IconFile, IconTrash, IconUpload, IconWarning, Spinner } from "./Icons";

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
    <section className="px-3 pb-3 pt-2">
      <div className="flex items-center justify-between px-2 pb-1.5">
        <h2 className="text-xs font-medium text-stone-500">Documents</h2>
        {docs && docs.length > 0 && <span className="text-xs text-stone-400">{docs.length}</span>}
      </div>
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
        className={`rounded-xl border border-dashed transition ${
          dragging ? "border-stone-500 bg-white" : "border-stone-300 hover:border-stone-400 hover:bg-white/60"
        }`}
      >
        <button
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
          className="flex w-full items-center gap-3 px-2.5 py-2.5 text-left disabled:cursor-wait"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white text-stone-700 ring-1 ring-stone-200">
            {uploading ? <Spinner /> : <IconUpload className="h-4 w-4" />}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-stone-800">{uploading ? "Uploading…" : "Upload a document"}</span>
            <span className="block text-xs text-stone-500">Drop a file or click · PDF, Word, TXT, MD</span>
          </span>
        </button>
        <input ref={inputRef} type="file" accept={ACCEPT} className="hidden" onChange={(e) => onFiles(e.target.files)} />
      </div>

      {pending && (
        <div role="dialog" className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm animate-fade-up">
          <p className="text-amber-950">
            You already have <strong>{pending.existing.title}</strong>. Is <strong>{pending.file.name}</strong> a newer
            version of it?
          </p>
          <p className="mt-1 text-xs text-amber-800">A new version replaces the old one: answers will only use the new file.</p>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <button
              className={BTN_PRIMARY}
              onClick={() => {
                const p = pending;
                setPending(null);
                void upload(p.file, { documentId: p.existing.id });
              }}
            >
              Yes, replace it
            </button>
            <button
              className={BTN_SECONDARY}
              onClick={() => {
                const p = pending;
                setPending(null);
                void upload(p.file, { asNew: true });
              }}
            >
              No, keep both
            </button>
            <button className="px-2 text-xs text-stone-600 hover:text-stone-900" onClick={() => setPending(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {(error ?? loadError) && (
        <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error ?? loadError}
        </p>
      )}
      {notice && <p className="mt-2 rounded-lg bg-stone-100 px-3 py-2 text-xs text-stone-700">{notice}</p>}

      <ul className="mt-2 space-y-0.5">
        {docs === null && (
          <li className="flex items-center gap-2 px-2 py-2 text-xs text-stone-500">
            <Spinner className="h-3.5 w-3.5" /> Loading…
          </li>
        )}
        {docs?.length === 0 && <li className="px-2 py-1 text-xs text-stone-500">No documents yet.</li>}
        {docs?.map((d) => <DocumentRow key={d.id} doc={d} onDeleted={load} />)}
      </ul>
    </section>
  );
}

const BTN_PRIMARY =
  "rounded-md bg-stone-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-stone-700 disabled:opacity-50";
const BTN_SECONDARY =
  "rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50";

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

  const status = latest?.status === "processing" ? "processing" : current?.status === "ready" && !current.reindexing ? "ready" : latestFailed ? "failed" : "other";
  return (
    <li className={`rounded-lg transition ${expanded ? "bg-white ring-1 ring-stone-200" : "hover:bg-stone-200/50"}`}>
      <button
        onClick={() => setExpanded((x) => !x)}
        aria-expanded={expanded}
        className="flex w-full items-start gap-2.5 px-2 py-2 text-left"
      >
        <span
          className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
            status === "failed" ? "bg-red-50 text-red-500" : "bg-stone-100 text-stone-700"
          }`}
        >
          <IconFile className="h-4 w-4" />
          {status === "ready" && (
            <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white">
              <IconCheck className="h-2.5 w-2.5" />
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-stone-900" title={doc.title}>
              {doc.title}
            </span>
            {current && (
              <span className="shrink-0 text-[11px] text-stone-400">v{current.version}</span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-xs text-stone-500">
            {current && status === "ready" ? <ReadyFacts version={current} /> : (current ?? latest) ? formatSize((current ?? latest).size_bytes) : null}
          </span>
        </span>
        <IconChevron className={`mt-2 h-3.5 w-3.5 shrink-0 text-stone-400 transition ${expanded ? "rotate-90" : ""}`} />
      </button>

      <div className="space-y-2 px-2 pb-2 empty:hidden">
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
        {current?.reindexing && <Badge tone="blue">Re-indexing for the current AI model. Searchable again in a moment.</Badge>}
        {current && status === "ready" && <SummaryProgress version={current} />}
        {warnings.length > 0 && !expanded && (
          <Badge tone="amber">Contains text addressed to an AI. Open to see it.</Badge>
        )}

        {expanded && (
          <div className="space-y-3 border-t border-stone-100 pt-2.5 text-xs">
            <p className="text-stone-500">
              {(current ?? latest)?.filename} · {formatSize((current ?? latest)?.size_bytes ?? 0)}
            </p>
            {current && <Overview version={current} />}

            {warnings.map((w, i) => (
              <div key={i} className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-950">
                <p className="flex items-center gap-1.5 font-medium">
                  <IconWarning className="h-3.5 w-3.5 text-amber-600" /> Text addressed to an AI
                </p>
                <p className="mt-1 text-amber-900">
                  This document contains what looks like instructions to an AI assistant. They&apos;re treated as plain
                  text and never followed, but you may want to check who wrote this:
                </p>
                <p className="mt-1.5 break-words rounded-md bg-white/70 p-1.5 font-mono text-[11px]">{w.excerpt}</p>
              </div>
            ))}

            <button
              onClick={() => setConfirming(true)}
              className="flex items-center gap-1.5 text-stone-500 transition hover:text-red-600"
            >
              <IconTrash className="h-3.5 w-3.5" /> Delete document
            </button>
          </div>
        )}
      </div>
      {confirming && (
        <ConfirmDelete
          title={doc.title}
          deleting={deleting}
          error={error}
          onCancel={() => {
            setConfirming(false);
            setError(null);
          }}
          onConfirm={remove}
        />
      )}
    </li>
  );
}

/** Centred dialog: deleting is permanent, so it gets a deliberate second step. */
function ConfirmDelete({
  title,
  deleting,
  error,
  onCancel,
  onConfirm,
}: {
  title: string;
  deleting: boolean;
  error: string | null;
  onCancel(): void;
  onConfirm(): void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !deleting && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleting, onCancel]);

  // Portal: the sidebar slides with a CSS translate, which would otherwise
  // trap this fixed overlay inside the sidebar.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/30 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-doc-title"
      onClick={(e) => e.target === e.currentTarget && !deleting && onCancel()}
    >
      <div className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl animate-fade-up">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-red-50 text-red-600">
          <IconTrash className="h-4 w-4" />
        </span>
        <h2 id="delete-doc-title" className="mt-4 text-base font-semibold text-stone-900">
          Delete “{title}”?
        </h2>
        <p className="mt-1.5 text-sm leading-6 text-stone-600">
          All its versions, its text, and chat answers based on it are removed. This can&apos;t be undone.
        </p>
        {error && (
          <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button
            ref={cancelRef}
            onClick={onCancel}
            disabled={deleting}
            className="h-9 rounded-md border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 hover:bg-stone-50"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={deleting}
            className="flex h-9 items-center gap-2 rounded-md bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-60"
          >
            {deleting && <Spinner className="h-3.5 w-3.5" />}
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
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
    <div className="rounded-md bg-white p-2.5 ring-1 ring-stone-200" aria-live="polite">
      <ol className="flex items-center gap-1 text-[11px]">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-1">
            <span
              className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                i < step
                  ? "bg-stone-800 text-white"
                  : i === step
                    ? "border-2 border-stone-800 text-stone-700"
                    : "border border-stone-300 text-stone-400"
              }`}
            >
              {i < step ? <IconCheck className="h-2.5 w-2.5" /> : i + 1}
            </span>
            <span className={i === step ? "font-medium text-stone-950" : i < step ? "text-stone-800" : "text-stone-400"}>
              {label}
            </span>
            {i < STEPS.length - 1 && <span className="mx-0.5 text-stone-300">›</span>}
          </li>
        ))}
      </ol>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-stone-100">
        <div className="h-full rounded-full bg-stone-800 transition-all duration-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1.5 text-[11px] text-stone-900">{detail}</p>
      {replacing !== null && (
        <p className="mt-1 text-[11px] text-stone-800">
          This is v{version.version}. Answers keep using v{replacing} until it&apos;s ready.
        </p>
      )}
    </div>
  );
}

/** "Ready · 60 pages · 12 tables": what was found in the file. */
function ReadyFacts({ version }: { version: DocVersion }) {
  const facts = [
    version.page_count ? `${version.page_count} page${version.page_count === 1 ? "" : "s"}` : null,
    version.table_count ? `${version.table_count} table${version.table_count === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return (
    <>
      <span className="text-emerald-700">Ready to ask</span>
      {facts.length > 0 && <span> · {facts.join(" · ")}</span>}
    </>
  );
}

/** Overview and example questions arrive after the document is searchable. */
function SummaryProgress({ version }: { version: DocVersion }) {
  if (version.summary_status !== "pending" && version.summary_status !== null) return null;
  return (
    <p className="flex items-center gap-1.5 text-[11px] text-stone-500">
      <Spinner className="h-3 w-3" />
      {version.summary ? "Finding example questions… you can ask now" : "Writing an overview… you can ask now"}
    </p>
  );
}

function Overview({ version }: { version: Doc["versions"][number] }) {
  const pending = version.summary_status === "pending" || (version.status === "ready" && version.summary_status === null);
  if (pending && !version.summary) {
    return <p className="text-stone-500">Writing an overview…</p>;
  }
  if (!pending && (version.summary_status === "failed" || !version.summary)) {
    return <p className="text-stone-500">No overview available. You can still ask questions about it.</p>;
  }
  return (
    <div className="space-y-2">
      <div>
        <p className="text-xs font-medium text-stone-500">
          Overview{version.summary_status === "ready_partial" ? " (from parts of the document)" : ""}
        </p>
        <p className="mt-1 leading-relaxed text-stone-700">{version.summary}</p>
      </div>
      {pending && <p className="text-stone-500">Finding questions it can answer…</p>}
      {!pending && version.suggested_questions.length > 0 && (
        <div>
          <p className="text-xs font-medium text-stone-500">Try asking</p>
          <ul className="mt-1.5 space-y-1">
            {version.suggested_questions.map((q) => (
              <li key={q}>
                <button
                  onClick={() => events.ask(q)}
                  className="w-full rounded-md px-2 py-1.5 text-left text-stone-600 underline decoration-stone-300 underline-offset-2 transition hover:bg-stone-100 hover:text-stone-900"
                >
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
    amber: "bg-amber-50 text-amber-900 ring-amber-200",
    blue: "bg-white text-stone-700 ring-stone-200",
    red: "bg-red-50 text-red-800 ring-red-200",
    green: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  }[tone];
  return <p className={`rounded-lg px-2.5 py-1.5 text-xs ring-1 ring-inset ${cls}`}>{children}</p>;
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

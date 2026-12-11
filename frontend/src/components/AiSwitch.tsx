"use client";

import { useState } from "react";
import { api, ApiError, type AiSettings } from "@/lib/api";

const TIPS = {
  local: "An open-source model running on this server. Your documents and questions stay here.",
  openai: "OpenAI's model. Your questions, and the passages from your documents that match them, are sent to OpenAI.",
};

/**
 * Picks which AI writes this user's answers. OpenAI needs a key: the user
 * pastes their own here (checked by the server before it's saved), unless
 * whoever runs the app set one up for everyone.
 */
export function AiSwitch({ ai, onChange }: { ai: AiSettings; onChange: (ai: AiSettings) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyFormOpen, setKeyFormOpen] = useState(false);

  async function choose(choice: AiSettings["choice"]) {
    if (saving) return;
    const option = ai.options.find((o) => o.id === choice);
    if (!option) return;
    if (choice === "openai" && !option.ready) {
      setKeyFormOpen(true);
      return;
    }
    if (choice === ai.choice) return;
    // With their own key they already agreed in the key form; with the
    // server's key, this is the moment to say what leaves the server.
    if (
      choice === "openai" &&
      !ai.keyHint &&
      !window.confirm(
        "Use OpenAI for your answers?\n\nYour questions, and the passages from your documents that match them, will be sent to OpenAI. Your files themselves stay here. You can switch back any time.",
      )
    ) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await api<{ ai: AiSettings }>("/api/auth/ai", { method: "PUT", body: JSON.stringify({ choice }) });
      onChange(res.ai);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't switch. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (ai.options.length < 2) {
    const only = ai.options[0];
    return only ? (
      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-800" title={TIPS[only.id]}>
        {only.label}
      </span>
    ) : null;
  }

  return (
    <div className="relative flex items-center gap-2 whitespace-nowrap">
      <div role="radiogroup" aria-label="AI used for your answers" className="flex rounded-full bg-zinc-100 p-0.5 text-xs">
        {ai.options.map((o) => {
          const on = o.id === ai.choice;
          return (
            <button
              key={o.id}
              role="radio"
              aria-checked={on}
              aria-label={o.label}
              disabled={saving}
              onClick={() => choose(o.id)}
              title={`${TIPS[o.id]} (${o.model})${o.ready ? "" : " Needs your OpenAI API key."}`}
              className={`rounded-full px-2.5 py-0.5 transition ${
                on
                  ? o.id === "openai"
                    ? "bg-amber-100 font-medium text-amber-900 shadow-sm"
                    : "bg-emerald-100 font-medium text-emerald-900 shadow-sm"
                  : "text-zinc-600 hover:text-zinc-900"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {ai.keyHint && (
        <button onClick={() => setKeyFormOpen((v) => !v)} className="text-xs text-zinc-500 underline" title="Your OpenAI key">
          Key {ai.keyHint}
        </button>
      )}
      {error && <span className="text-xs text-red-600">{error}</span>}
      {keyFormOpen && (
        <KeyForm
          ai={ai}
          onDone={(next) => {
            setKeyFormOpen(false);
            setError(null);
            if (next) onChange(next);
          }}
        />
      )}
    </div>
  );
}

function KeyForm({ ai, onDone }: { ai: AiSettings; onDone: (ai: AiSettings | null) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const model = ai.options.find((o) => o.id === "openai")?.model ?? "OpenAI";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!key.trim() || busy) return;
    setBusy("save");
    setError(null);
    try {
      const res = await api<{ ai: AiSettings }>("/api/auth/openai-key", {
        method: "PUT",
        body: JSON.stringify({ key: key.trim() }),
      });
      setKey("");
      onDone(res.ai);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save the key. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy("remove");
    setError(null);
    try {
      const res = await api<{ ai: AiSettings }>("/api/auth/openai-key", { method: "DELETE" });
      onDone(res.ai);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't remove the key. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <form
      onSubmit={save}
      className="absolute left-0 top-full z-30 mt-2 w-80 whitespace-normal rounded-lg border border-zinc-200 bg-white p-4 text-sm shadow-lg"
    >
      <p className="font-medium text-zinc-900">{ai.keyHint ? "Your OpenAI key" : "Use OpenAI for your answers"}</p>
      <p className="mt-1 text-xs text-zinc-600">
        Answers will come from {model}, billed to your OpenAI account. Your questions, and the passages from your
        documents that match them, are sent to OpenAI. Your files stay here.
      </p>
      <p className="mt-1 text-xs text-zinc-600">
        The key is checked with OpenAI, stored encrypted, used only for your questions, and never shown again.
      </p>
      {ai.keyHint && <p className="mt-2 text-xs text-zinc-700">Saved key: {ai.keyHint}</p>}
      <label className="mt-3 block text-xs font-medium text-zinc-700" htmlFor="openai-key">
        {ai.keyHint ? "Replace with a new key" : "API key"}
      </label>
      <input
        id="openai-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        placeholder="sk-…"
        className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5 font-mono text-xs focus:border-zinc-500 focus:outline-none"
        autoFocus
      />
      <p className="mt-1 text-xs text-zinc-500">
        Get one at{" "}
        <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer" className="underline">
          platform.openai.com/api-keys
        </a>
      </p>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {error}
        </p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="submit"
          disabled={!key.trim() || busy !== null}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
        >
          {busy === "save" ? "Checking with OpenAI…" : ai.keyHint ? "Check and replace" : "Check and use OpenAI"}
        </button>
        <button type="button" onClick={() => onDone(null)} className="px-2 py-1.5 text-xs text-zinc-600">
          Cancel
        </button>
        {ai.keyHint && (
          <button type="button" onClick={remove} disabled={busy !== null} className="ml-auto text-xs text-red-600 underline">
            {busy === "remove" ? "Removing…" : "Remove key"}
          </button>
        )}
      </div>
    </form>
  );
}

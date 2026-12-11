"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "@/lib/api";
import { IconTrash, IconWarning } from "./Icons";

export function DeleteAccount() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/account", { method: "DELETE", body: JSON.stringify({ password }) });
      router.replace("/signup");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't delete the account. Try again.");
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-sm text-red-600 hover:bg-red-50"
      >
        <IconTrash className="h-4 w-4" /> Delete account
      </button>
    );
  }

  // Portal: rendered from the sliding sidebar, which would trap a fixed overlay.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/30 p-4" role="dialog" aria-modal="true">
      <form onSubmit={confirm} className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl animate-fade-up">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-red-100 text-red-600">
          <IconWarning className="h-5 w-5" />
        </span>
        <h2 className="mt-4 text-lg font-semibold text-stone-900">Delete your account?</h2>
        <p className="mt-2 text-sm text-stone-600">
          This permanently deletes your account, every document and its text, and all your chats. It can&apos;t be
          undone.
        </p>
        <label className="mt-4 block">
          <span className="mb-1 block text-sm font-medium text-stone-700">Enter your password to confirm</span>
          <input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="block h-10 w-full rounded-lg border border-stone-300 px-3 text-sm outline-none focus:border-red-500 focus:ring-4 focus:ring-red-500/15"
          />
        </label>
        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="h-9 rounded-md border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 hover:bg-stone-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !password}
            className="h-9 rounded-md bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-50"
          >
            {busy ? "Deleting…" : "Delete everything"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

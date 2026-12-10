"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";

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
      <button onClick={() => setOpen(true)} className="text-zinc-500 underline hover:text-red-700">
        Delete account
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true">
      <form onSubmit={confirm} className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl">
        <h2 className="text-base font-semibold text-zinc-900">Delete your account?</h2>
        <p className="mt-2 text-sm text-zinc-600">
          This permanently deletes your account, every document and its text, and all your chats. It can&apos;t be
          undone.
        </p>
        <label className="mt-4 block">
          <span className="mb-1 block text-sm font-medium text-zinc-700">Enter your password to confirm</span>
          <input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
        </label>
        {error && (
          <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 text-sm underline">
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !password}
            className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? "Deleting…" : "Delete everything"}
          </button>
        </div>
      </form>
    </div>
  );
}
